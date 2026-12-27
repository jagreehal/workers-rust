#!/usr/bin/env bash
# Runs the tests on real AWS Lambda, then deletes everything it created. Run it before releasing a change to
# runtimes/lambda.mjs or runtimes/node.mjs: AWS_PROFILE=<profile> npm run test:lambda
# While it runs, the test app is public at an address that is hard to guess.
set -euo pipefail
cd "$(dirname "$0")"
export AWS_PAGER=""

name="workers-rust-test-$(date +%s)"
work=$(mktemp -d)
functions=()
role=""
web=""
bucket=""

cleanup() {
  for function in ${functions[@]+"${functions[@]}"}; do
    aws lambda delete-function --function-name "$function" >/dev/null || echo "NOT DELETED: function $function"
  done
  if [ -n "$web" ]; then
    aws lambda-web delete-web-function --function-name "$name-web" >/dev/null || echo "NOT DELETED: web function $name-web"
  fi
  if [ -n "$bucket" ]; then
    aws s3api list-object-versions --bucket "$bucket" --query '{Objects: Versions[].{Key: Key, VersionId: VersionId}}' >"$work/objects.json"
    if grep -q VersionId "$work/objects.json"; then
      aws s3api delete-objects --bucket "$bucket" --delete "file://$work/objects.json" >/dev/null || true
    fi
    aws s3api delete-bucket --bucket "$bucket" || echo "NOT DELETED: bucket $bucket"
  fi
  if [ -n "$role" ]; then aws iam delete-role --role-name "$name" || echo "NOT DELETED: role $name"; fi
  rm -rf "$work"
}
trap cleanup EXIT

zip -qr "$work/app.zip" dist ordinary-error.mjs
role=$(aws iam create-role --role-name "$name" --query Role.Arn --output text --assume-role-policy-document \
  '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}')
sleep 12 # Lambda cannot use a new role at once.

create() { # <function> <handler>
  aws lambda create-function --function-name "$1" --handler "$2" --runtime nodejs26.x --role "$role" \
    --memory-size 512 --timeout 15 --environment 'Variables={GREETING=Hello}' --zip-file "fileb://$work/app.zip" >/dev/null
  functions+=("$1")
  aws lambda wait function-active-v2 --function-name "$1"
}

url() { # <function> <invoke mode>
  aws lambda add-permission --function-name "$1" --statement-id url --principal '*' \
    --action lambda:InvokeFunctionUrl --function-url-auth-type NONE >/dev/null
  aws lambda add-permission --function-name "$1" --statement-id invoke --principal '*' \
    --action lambda:InvokeFunction --invoked-via-function-url >/dev/null
  aws lambda create-function-url-config --function-name "$1" --auth-type NONE --invoke-mode "$2" \
    --query FunctionUrl --output text
}

failed=0

create "$name" dist/lambda.handler
base=$(url "$name" BUFFERED)
sleep 5
BASE_URL=${base%/} node --test --test-skip-pattern="streams the response" runtimes.test.mjs || failed=1

create "$name-stream" dist/lambda.streamHandler
base=$(url "$name-stream" RESPONSE_STREAM)
sleep 5
BASE_URL=${base%/} node --test runtimes.test.mjs || failed=1

# Web Functions take their code from a versioned bucket that Lambda can read.
aws s3api create-bucket --bucket "$name" --create-bucket-configuration "LocationConstraint=$(aws configure get region)" >/dev/null
bucket=$name
aws s3api put-bucket-versioning --bucket "$bucket" --versioning-configuration Status=Enabled
aws s3api put-bucket-policy --bucket "$bucket" --policy '{"Version":"2012-10-17","Statement":[{"Effect":"Allow",
  "Principal":{"Service":"lambda.amazonaws.com"},"Action":["s3:GetObject","s3:GetObjectVersion"],
  "Resource":"arn:aws:s3:::'"$bucket"'/*","Condition":{"StringEquals":{"aws:SourceAccount":"'"$(aws sts get-caller-identity --query Account --output text)"'"}}}]}'
web=1
aws lambda-web deploy --create --name "$name-web" --code dist --entry-point node.mjs --runtime nodejs26.x \
  --env GREETING=Hello --execution-role-arn "$role" --bucket-name "$bucket" | tee "$work/web.txt"
base=$(grep -oE 'https://[^" ]+lambda-web[^" ]+' "$work/web.txt" | head -1)
sleep 5
BASE_URL=${base%/} node --test runtimes.test.mjs || failed=1

create "$name-error" ordinary-error.handler
log=$(aws lambda invoke --function-name "$name-error" --log-type Tail --query LogResult --output text "$work/error.json" | base64 -d)
grep -q "Error: an ordinary bug" <<<"$log" && grep -q "Runtime exited with error" "$work/error.json" ||
  { echo "Lambda did not report the error: $log"; failed=1; }

exit $failed

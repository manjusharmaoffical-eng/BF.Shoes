#!/usr/bin/env bash
set -Eeuo pipefail

# Create a private local PostgreSQL dump, upload it to Cloudflare R2, then
# download it again and verify its byte count, SHA-256 and pg_restore catalog.
# This verifies the archive transfer, not a database restore.
# Credentials are read only from the process environment and never put in argv.

: "${DATABASE_URL:?Set DATABASE_URL in the process environment (do not paste it into chat).}"
: "${R2_ACCOUNT_ID:?Set R2_ACCOUNT_ID in the process environment.}"
: "${R2_ACCESS_KEY_ID:?Set R2_ACCESS_KEY_ID in the process environment.}"
: "${R2_SECRET_ACCESS_KEY:?Set R2_SECRET_ACCESS_KEY in the process environment.}"

if [[ ! "$R2_ACCOUNT_ID" =~ ^[A-Fa-f0-9]{32}$ ]]; then
  echo "R2_ACCOUNT_ID must be a 32-character Cloudflare account ID" >&2
  exit 1
fi

R2_BUCKET="${R2_BUCKET:-bf-shoes-db-backups}"
R2_PREFIX="${R2_PREFIX:-bf-shoes}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/bf-shoes-db-backups}"
if [[ ! "$R2_BUCKET" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]]; then
  echo "R2_BUCKET must be a valid lowercase bucket name" >&2
  exit 1
fi
if [[ -n "$R2_PREFIX" && ! "$R2_PREFIX" =~ ^[A-Za-z0-9][A-Za-z0-9/_-]*$ ]]; then
  echo "R2_PREFIX contains unsupported characters" >&2
  exit 1
fi

command -v aws >/dev/null 2>&1 || { echo "AWS CLI is required for the R2 S3-compatible API" >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required to verify the downloaded backup" >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "pg_restore is required to verify the downloaded archive" >&2; exit 1; }

umask 077
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
run_dir="$(mktemp -d "$BACKUP_DIR/.r2-run.XXXXXX")"
chmod 700 "$run_dir"
trap 'rm -rf "$run_dir"' EXIT

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_DIR="$run_dir" "$SCRIPT_DIR/backup-db.sh"
unset DATABASE_URL
local_dump="$(find "$run_dir" -maxdepth 1 -type f -name 'bf-shoes-*.dump' -print -quit)"
if [[ -z "$local_dump" || ! -s "$local_dump" ]]; then
  echo "The PostgreSQL backup script did not create a non-empty dump" >&2
  exit 1
fi

local_file="$BACKUP_DIR/$(basename "$local_dump")"
if [[ -e "$local_file" ]]; then
  echo "A local backup with this timestamp already exists; refusing to overwrite it" >&2
  exit 1
fi
mv "$local_dump" "$local_file"
chmod 600 "$local_file"

# AWS CLI reads these credentials from its environment, not command arguments.
export AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="auto"
export AWS_REGION="auto"
export AWS_EC2_METADATA_DISABLED="true"
export AWS_PAGER=""
export AWS_CONFIG_FILE="/dev/null"
export AWS_SHARED_CREDENTIALS_FILE="/dev/null"
unset AWS_SESSION_TOKEN AWS_PROFILE R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY

endpoint="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
run_suffix="${run_dir##*.}"
base_name="$(basename "$local_file" .dump)"
if [[ -n "$R2_PREFIX" ]]; then
  object_key="${R2_PREFIX%/}/${base_name}-${run_suffix}.dump"
else
  object_key="${base_name}-${run_suffix}.dump"
fi

local_size="$(wc -c < "$local_file" | tr -d '[:space:]')"
local_sha="$(sha256sum "$local_file" | awk '{print $1}')"
aws s3 cp "$local_file" "s3://${R2_BUCKET}/${object_key}" --endpoint-url "$endpoint" --only-show-errors --no-progress

remote_size="$(aws s3api head-object --bucket "$R2_BUCKET" --key "$object_key" --endpoint-url "$endpoint" --query ContentLength --output text)"
if [[ ! "$remote_size" =~ ^[0-9]+$ || "$remote_size" != "$local_size" ]]; then
  echo "R2 object size does not match the local backup" >&2
  exit 1
fi

download_file="$(mktemp "$run_dir/r2-download.XXXXXX")"
chmod 600 "$download_file"
aws s3 cp "s3://${R2_BUCKET}/${object_key}" "$download_file" --endpoint-url "$endpoint" --only-show-errors --no-progress
download_sha="$(sha256sum "$download_file" | awk '{print $1}')"
if [[ "$download_sha" != "$local_sha" ]]; then
  echo "Downloaded R2 backup SHA-256 does not match the local backup" >&2
  exit 1
fi

# Do not pass R2 credentials into pg_restore or any later child process.
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE
pg_restore --list "$download_file" >/dev/null

echo "R2 backup upload/download verification passed."
echo "Bucket: $R2_BUCKET"
echo "Object: $object_key"
echo "Bytes: $local_size"
echo "SHA-256: $local_sha"
echo "Archive catalog check: PASS (pg_restore --list)"
echo "Local backup retained: $local_file"

# Backend-only Daraja secret entry - masked interactive wrapper (Windows).
#
# Prompts with masked input for each secret value, keeps them only in this
# process environment while invoking one of the backend-only scripts, then
# clears them. Nothing is echoed, logged, or written inside the repository.
#
# Path A - merge into the existing AWS Secrets Manager JSON (recommended for the
# production VM). Requires an authenticated AWS admin session (aws login --profile mireli):
#   pwsh -File scripts\daraja-secrets-prompt.ps1 -SecretId <secret-arn> -Check
#   pwsh -File scripts\daraja-secrets-prompt.ps1 -SecretId <secret-arn> -DryRun
#   pwsh -File scripts\daraja-secrets-prompt.ps1 -SecretId <secret-arn>
#
# Path B - merge into a server env file outside the repository:
#   pwsh -File scripts\daraja-secrets-prompt.ps1 -TargetEnvFile \\server\share\mireli-runtime.env
#
# On the production VM, prefer running scripts/set-daraja-env.mjs directly in a
# root-only shell and reading values with `read -rs`.

param(
  [string]$TargetEnvFile,
  [string]$SecretId,
  [string]$Region = "eu-north-1",
  [string]$Profile = "mireli",
  [switch]$Check,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($TargetEnvFile) -and [string]::IsNullOrWhiteSpace($SecretId)) {
  throw "Choose one backend target: -SecretId <arn> (Path A, Secrets Manager merge) or -TargetEnvFile <server-env-file> (Path B)."
}
if (-not [string]::IsNullOrWhiteSpace($TargetEnvFile) -and -not [string]::IsNullOrWhiteSpace($SecretId)) {
  throw "Use either -SecretId or -TargetEnvFile, not both."
}

$mergeScript = Join-Path $PSScriptRoot "merge-daraja-secret.mjs"
$envScript = Join-Path $PSScriptRoot "set-daraja-env.mjs"

# Read-only presence check: never prompts for values.
if ($Check) {
  if ($SecretId) {
    & node $mergeScript --secret-id $SecretId --region $Region --profile $Profile --check
  } else {
    & node $envScript --target $TargetEnvFile --check
  }
  exit $LASTEXITCODE
}

$secretKeys = @(
  "MPESA_CONSUMER_KEY",
  "MPESA_CONSUMER_SECRET",
  "MPESA_PASSKEY",
  "MPESA_INITIATOR_PASSWORD",
  "MPESA_SECURITY_CREDENTIAL"
)
$plainKeys = @(
  "MPESA_MODE",
  "MPESA_ENVIRONMENT",
  "MPESA_SHORTCODE",
  "MPESA_CALLBACK_BASE_URL",
  "MPESA_APPROVED_PRODUCTS",
  "MPESA_B2C_PRODUCT_APPROVED",
  "MPESA_LIVE_PAYOUTS_ENABLED",
  "MPESA_B2C_SHORTCODE",
  "MPESA_INITIATOR_NAME",
  "MPESA_QR_TRX_CODE",
  "MPESA_MANUAL_PAYBILL_ENABLED"
)
# Safe defaults: credentials are stored while MPESA_MODE stays "mock" and
# B2C / live payouts stay OFF. Flipping to live happens only after the final
# reviewed approval and a deliberate operator change (see DARAJA_SECURE_SETUP.md).
$defaults = @{
  "MPESA_MODE"                    = "mock"
  "MPESA_ENVIRONMENT"             = "production"
  "MPESA_SHORTCODE"               = "7106604"
  "MPESA_CALLBACK_BASE_URL"       = "https://mireli.online"
  "MPESA_APPROVED_PRODUCTS"       = "stk_push,c2b,dynamic_qr,transaction_status,account_balance,pull_transactions"
  "MPESA_B2C_PRODUCT_APPROVED"    = "false"
  "MPESA_LIVE_PAYOUTS_ENABLED"    = "false"
}

try {
  Write-Host "Daraja secure entry ($(if ($SecretId) { 'Secrets Manager merge' } else { 'server env file' })). Press Enter to keep a default/current value; type the new value to change it."
  foreach ($key in $plainKeys) {
    $prompt = if ($defaults.ContainsKey($key)) { "$key [$($defaults[$key])]" } else { "$key (blank to leave unchanged)" }
    $value = Read-Host -Prompt $prompt
    if ([string]::IsNullOrWhiteSpace($value) -and $defaults.ContainsKey($key)) { $value = $defaults[$key] }
    if (-not [string]::IsNullOrWhiteSpace($value)) { Set-Item -Path "Env:$key" -Value $value.Trim() }
  }
  foreach ($key in $secretKeys) {
    $secure = Read-Host -Prompt "$key (masked; blank to leave unchanged)" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
      $value = [Runtime.InteropServices.Marshal]::PtrToStringUni($bstr)
      if (-not [string]::IsNullOrWhiteSpace($value)) { Set-Item -Path "Env:$key" -Value $value.Trim() }
    } finally {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
  }
  if ($SecretId) {
    $nodeArgs = @($mergeScript, "--secret-id", $SecretId, "--region", $Region, "--profile", $Profile)
  } else {
    $nodeArgs = @($envScript, "--target", $TargetEnvFile)
  }
  if ($DryRun) { $nodeArgs += "--dry-run" }
  & node @nodeArgs
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 2) { exit $LASTEXITCODE }
} finally {
  foreach ($key in ($secretKeys + $plainKeys)) { Remove-Item -Path "Env:$key" -ErrorAction SilentlyContinue }
}

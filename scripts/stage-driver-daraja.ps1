# Operator-run, credential-only production staging. No live payout activation.
# Use the production security credential from Safaricom's official generator.
[CmdletBinding()]
param([switch]$DryRun)
$ErrorActionPreference = 'Stop'
$secretId = 'arn:aws:secretsmanager:eu-north-1:036834403673:secret:MireliRuntimeSecret-ZFKumq6omzVM-ynOsf3'
$region = 'eu-north-1'
$profile = 'mireli'
$mergeScript = Join-Path $PSScriptRoot 'merge-daraja-secret.mjs'
$keys = @('MPESA_MODE','MPESA_ENVIRONMENT','MPESA_CONSUMER_KEY','MPESA_CONSUMER_SECRET','MPESA_SHORTCODE','MPESA_PASSKEY','MPESA_CALLBACK_BASE_URL','MPESA_B2C_SHORTCODE','MPESA_INITIATOR_NAME','MPESA_INITIATOR_PASSWORD','MPESA_SECURITY_CREDENTIAL','MPESA_CERT','MPESA_APPROVED_PRODUCTS','MPESA_B2C_PRODUCT_APPROVED','MPESA_LIVE_PAYOUTS_ENABLED','MPESA_LIVE_REFUNDS_ENABLED','MPESA_QR_TRX_CODE','MPESA_MANUAL_PAYBILL_ENABLED','MPESA_STK_TRANSACTION_TYPE','MPESA_STK_PARTY_B')
try {
  foreach ($key in $keys) { Remove-Item -Path "Env:$key" -ErrorAction SilentlyContinue }
  $account = (& aws sts get-caller-identity --profile $profile --query Account --output text 2>$null)
  if ($LASTEXITCODE -ne 0 -or "$account".Trim() -ne '036834403673') { throw 'AWS account verification failed. Refresh the mireli profile; no changes made.' }
  $verifiedArn = (& aws secretsmanager describe-secret --secret-id $secretId --region $region --profile $profile --query ARN --output text 2>$null)
  if ($LASTEXITCODE -ne 0 -or "$verifiedArn".Trim() -ne $secretId) { throw 'Production secret ARN could not be verified; no credential requested or changes made.' }
  Write-Host 'Mireli production: stage the encrypted API credential only. Passenger settings unchanged; no payout gate enabled.'
  $secure = Read-Host -AsSecureString 'Paste the Safaricom PRODUCTION SecurityCredential (not the plaintext password)'
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $value = [Runtime.InteropServices.Marshal]::PtrToStringUni($ptr).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  # Accept copied ciphertext with a surrounding quote, JSON wrapper, line
  # wrapping or omitted base64 padding. Do not guess or drop arbitrary symbols.
  $rawLength = $value.Length
  if ($value -match '^\s*\{') {
    try { $object = ConvertFrom-Json -InputObject $value -ErrorAction Stop; $value = [string]$object.SecurityCredential } catch { throw 'Invalid credential JSON; no changes made.' }
  }
  $value = $value.Trim().Trim([char[]]@('"',"'",[char]0x201C,[char]0x201D)).Trim()
  $value = $value -replace '^SecurityCredential\s*:\s*',''
  $value = $value.Trim().Trim([char[]]@('"',"'",[char]0x201C,[char]0x201D))
  $value = $value -replace '[\s\u200B\u200C\u200D\uFEFF]',''
  if ($value -match '^(?:[A-Za-z0-9_\-]+={0,2})$') { $value = $value.Replace('-','+').Replace('_','/') }
  if ($value -notmatch '^[A-Za-z0-9+/]+={0,2}$') { throw "Invalid encrypted credential format ($rawLength characters, unexpected punctuation); no changes made. Copy only the generated value." }
  if ($value.Length % 4 -eq 2) { $value += '==' } elseif ($value.Length % 4 -eq 3) { $value += '=' }
  try { $decoded = [Convert]::FromBase64String($value) } catch { throw "Invalid encrypted credential format ($rawLength characters); no changes made." }
  if ($decoded.Length -notin @(128,256,384,512)) { throw "Unexpected encrypted credential length ($($decoded.Length) decoded bytes); no changes made." }
  $value = [Convert]::ToBase64String($decoded)
  $env:MPESA_INITIATOR_NAME = 'mireliapi'
  $env:MPESA_SECURITY_CREDENTIAL = $value
  $env:MPESA_B2C_PRODUCT_APPROVED = 'true'
  $env:MPESA_LIVE_PAYOUTS_ENABLED = 'false'
  $argsList = @($mergeScript,'--secret-id',$secretId,'--region',$region,'--profile',$profile)
  & node @argsList --dry-run
  if ($LASTEXITCODE -ne 0) { throw 'Credential staging dry run failed; no changes made.' }
  if ($DryRun) { return }
  if ((Read-Host 'Type STAGE to save the four scoped keys without enabling payouts') -cne 'STAGE') { Write-Host 'Cancelled; no changes made.'; return }
  & node @argsList
  if ($LASTEXITCODE -ne 0) { throw 'Credential staging failed; verify status before retrying.' }
  Write-Host 'Credential staged. No transfer initiated. Do not enable payouts until readiness and privacy tests pass.'
} finally {
  foreach ($key in $keys) { Remove-Item -Path "Env:$key" -ErrorAction SilentlyContinue }
  if (Get-Variable decoded -ErrorAction SilentlyContinue) { if ($decoded) { [Array]::Clear($decoded,0,$decoded.Length) } }
  $value = $null
  if (Get-Variable secure -ErrorAction SilentlyContinue) { if ($secure) { $secure.Dispose() } }
}

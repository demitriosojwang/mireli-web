# Operator-run read-only staging verification. Do not print secret values.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$profile = 'mireli'
$region = 'eu-north-1'
$instance = 'i-097df027e02b0708f'
$account = (& aws sts get-caller-identity --profile $profile --query Account --output text 2>$null)
if ($LASTEXITCODE -ne 0 -or "$account".Trim() -ne '036834403673') { throw 'Mireli AWS identity not verified.' }
$commands = @'
set -eu
echo "Service: $(systemctl is-active mireli-app)"
for k in MPESA_INITIATOR_NAME MPESA_SECURITY_CREDENTIAL MPESA_B2C_PRODUCT_APPROVED MPESA_LIVE_PAYOUTS_ENABLED MIRELI_FOUNDER_AUTO_DISBURSEMENTS_ENABLED MIRELI_BANK_PAYOUTS_ENABLED; do
  if grep -qw "$k" /usr/local/bin/mireli-start; then echo "$k allowlisted: yes"; else echo "$k allowlisted: no"; fi
done
docker exec mireli node -e 'const e=process.env; console.log(JSON.stringify({liveCollection:e.MPESA_MODE==="live",production:e.MPESA_ENVIRONMENT==="production",shortcodeMatches:e.MPESA_SHORTCODE==="7106604",payoutShortcodeMatches:e.MPESA_B2C_SHORTCODE==="7106604",initiatorMatches:e.MPESA_INITIATOR_NAME==="mireliapi",securityCredentialPresent:!!e.MPESA_SECURITY_CREDENTIAL,b2cApproved:e.MPESA_B2C_PRODUCT_APPROVED==="true",livePayoutsEnabled:e.MPESA_LIVE_PAYOUTS_ENABLED==="true",founderAutoEnabled:e.MIRELI_FOUNDER_AUTO_DISBURSEMENTS_ENABLED==="true",founderMpesaEnabled:e.MIRELI_FOUNDER_MPESA_PAYOUTS_ENABLED==="true",bankPayoutsEnabled:e.MIRELI_BANK_PAYOUTS_ENABLED==="true"}))'
curl -fsS -o /dev/null -w 'Health HTTP %{http_code}\n' https://mireli.online/api/health
'@
$params = @{ commands = @($commands) } | ConvertTo-Json -Compress
$file = Join-Path ([IO.Path]::GetTempPath()) ('mireli-readiness-' + [guid]::NewGuid() + '.json')
try {
  [IO.File]::WriteAllText($file,$params,[Text.UTF8Encoding]::new($false))
  $command = (& aws ssm send-command --instance-ids $instance --document-name AWS-RunShellScript --comment 'Mireli read-only payout staging verification' --parameters "file://$file" --profile $profile --region $region --query Command.CommandId --output text)
  if($LASTEXITCODE -ne 0 -or "$command" -notmatch '^[a-f0-9-]{36}$'){throw 'SSM command not accepted.'}
  & aws ssm wait command-executed --command-id $command --instance-id $instance --region $region --profile $profile
  & aws ssm get-command-invocation --command-id $command --instance-id $instance --region $region --profile $profile --query '{Status:Status,Output:StandardOutputContent,Error:StandardErrorContent}' --output json
} finally { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue }

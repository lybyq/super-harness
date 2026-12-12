param([Parameter(Mandatory)][string]$Registry,[ValidateSet('web','desktop')][string]$Profile='desktop',[Parameter(Mandatory)][string]$Dsh)
$ErrorActionPreference='Stop'
$registryUri=[uri]$Registry
if (!$registryUri.IsAbsoluteUri -or $registryUri.Scheme -notin 'https','http'){throw '请填内网 npm 地址'}
$before=$env:npm_config_registry
try {
  $env:npm_config_registry=$Registry
  & $Dsh plugin --profile $Profile add '@nova-cbb/dsh-superagent-intranet@0.2.0-rc.5.2' --registry $Registry
  if ($LASTEXITCODE){throw "插件安装失败 $LASTEXITCODE"}
} finally {$env:npm_config_registry=$before}

param([Parameter(Mandatory)][uri]$Registry,[string]$Kit=$PSScriptRoot,[switch]$Publish)
$ErrorActionPreference='Stop'
if(!$Registry.IsAbsoluteUri -or $Registry.Scheme -notin 'https','http' -or $Registry.UserInfo -or $Registry.Query -or $Registry.Fragment -or $Registry.Host -in 'registry.npmjs.org','registry.npmmirror.com'){throw '请指定内网可写 hosted registry 地址'}
$registryUrl=$Registry.AbsoluteUri
$rows=Get-Content (Join-Path $Kit 'packages.json') -Raw -Encoding utf8|ConvertFrom-Json
foreach($row in $rows){
  $tar=Join-Path $Kit $row.file
  if((Get-FileHash -LiteralPath $tar).Hash -ne $row.sha256){throw "文件校验失败：$tar"}
}
foreach($row in $rows){
  $spec="$($row.name)@$($row.version)"
  $extra=@("--registry=$registryUrl")
  if($row.name.StartsWith('@')){$extra+="--$($row.name.Split('/')[0]):registry=$registryUrl"}
  $reply=& npm.cmd view $spec dist.integrity --json @extra 2>&1
  $status=$LASTEXITCODE
  if($status -eq 0){
    $existing=($reply -join "`n")|ConvertFrom-Json
    if($existing -ne $row.integrity){throw "同名版本内容不一致，停止：$spec"}
    Write-Output "已存在 $spec";continue
  }
  if(($reply -join "`n") -notmatch 'E404'){throw "查询失败，请检查认证或仓库地址：$spec"}
  if(!$Publish){Write-Output "待发布 $spec";continue}
  $tar=Join-Path $Kit $row.file
  & npm.cmd publish $tar @extra --ignore-scripts --tag nova-import
  if($LASTEXITCODE){throw "发布失败：$spec"}
  $actual=(& npm.cmd view $spec dist.integrity --json @extra)|ConvertFrom-Json
  if($LASTEXITCODE -or $actual -ne $row.integrity){throw "发布后完整性不符：$spec"}
}

<#
.SYNOPSIS
  modrinth-manage 一键安装脚本(新设备安装 / 源机打包)

.DESCRIPTION
  新设备:把本文件与项目文件放在同一目录,运行:
    powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
  它会自动:检测/安装 Node.js -> 安装依赖 -> 注册全局命令 -> 自检。

  源机打包:install.ps1 -Pack
  把工具必需文件(几百 KB)打成 zip,排除 node_modules 和大 .mrpack,
  方便拷贝到新设备。新设备解压后运行上面的安装命令即可。

  国内网络可加参数: -Registry https://registry.npmmirror.com
#>
[CmdletBinding()]
param(
    [switch]$Pack,                  # 打包模式(源机):打分发 zip
    [string]$PackOut = "",          # 打包输出路径(默认:项目根\modrinth-manage-dist.zip)
    [ValidateSet('Global', 'Link')]
    [string]$Mode = 'Global',       # Global=npm pack+install -g(装完文件夹可删);Link=npm ci+link(开发用)
    [switch]$NoAutoInstallNode,     # 关闭 Node 缺失时的 winget 自动安装
    [string]$NodeMinVersion = "",   # 覆盖最低 Node 版本(默认读 package.json engines)
    [string]$Registry = "",         # npm 镜像,如 https://registry.npmmirror.com
    [switch]$InstallFallback,       # npm ci 失败时改用 npm install 兜底
    [switch]$SkipInstall,           # 跳过本地 npm ci(仅 Link 模式有意义)
    [switch]$RunTests,              # 安装后跑 npm run test(仓库当前无测试文件,会失败)
    [switch]$NoVerify               # 跳过安装后自检
)

$ErrorActionPreference = 'Stop'

# 脚本所在目录(与调用者 cwd 无关)
$root = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($root)) { $root = (Get-Location).Path }

function Show-Error { param([string]$msg) Write-Host "[错误] $msg" -ForegroundColor Red }
function Show-Ok    { param([string]$msg) Write-Host "[完成] $msg" -ForegroundColor Green }
function Show-Step  { param([string]$msg) Write-Host ">> $msg" }

# 退出码约定:
# 0 成功 | 1 未预期异常 | 2 参数互斥 | 3 Node缺失 | 4 无winget | 5 winget装Node失败
# 6 Node版本过低 | 7 版本解析失败 | 10 有Node无npm | 11 npm ci失败 | 12 兜底也失败
# 13 npm link失败 | 14 npm pack失败 | 15 npm install -g失败 | 20 自检失败 | 21 测试失败
# 30 打包缺文件 | 31 zip创建失败 | 40 不在项目根

# ────────────────────────────── 打包分支 ──────────────────────────────
if ($Pack) {
    $conflicts = @()
    if ($Mode -ne 'Global')       { $conflicts += '-Mode' }
    if ($NoAutoInstallNode)       { $conflicts += '-NoAutoInstallNode' }
    if ($NodeMinVersion -ne '')   { $conflicts += '-NodeMinVersion' }
    if ($Registry -ne '')         { $conflicts += '-Registry' }
    if ($InstallFallback)         { $conflicts += '-InstallFallback' }
    if ($SkipInstall)             { $conflicts += '-SkipInstall' }
    if ($RunTests)                { $conflicts += '-RunTests' }
    if ($NoVerify)                { $conflicts += '-NoVerify' }
    if ($conflicts.Count -gt 0) {
        Show-Error "-Pack 不能与以下参数同时使用: $($conflicts -join ', ')"
        exit 2
    }

    # 白名单清单(显式列出,天然排除 node_modules/大 mrpack/参考文档)
    $items = @('bin', 'src', 'package.json', 'package-lock.json', 'tsconfig.json', 'vitest.config.ts', 'install.ps1')
    if (Test-Path (Join-Path $root 'tests')) { $items += 'tests' }

    $paths = @()
    $missing = @()
    foreach ($it in $items) {
        $p = Join-Path $root $it
        if (Test-Path $p) { $paths += $p } else { $missing += $it }
    }
    if ($missing.Count -gt 0) {
        Show-Error "打包失败:缺少文件/目录: $($missing -join ', ')。请确认 install.ps1 位于项目根目录。"
        exit 30
    }

    $out = $PackOut
    if ([string]::IsNullOrWhiteSpace($out)) { $out = Join-Path $root 'modrinth-manage-dist.zip' }
    try {
        Compress-Archive -Path $paths -DestinationPath $out -CompressionLevel Optimal -Force
    } catch {
        Show-Error "创建压缩包失败: $_"
        exit 31
    }
    $sizeKb = [math]::Round((Get-Item $out).Length / 1KB, 1)
    Show-Ok "打包完成: $out ($sizeKb KB)"
    Show-Step "把此 zip 拷到新设备,解压后运行:"
    Write-Host '  powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1'
    exit 0
}

# ────────────────────────────── 安装分支 ──────────────────────────────

# 1. 根目录校验
if (-not (Test-Path (Join-Path $root 'package.json'))) {
    Show-Error "install.ps1 必须与 package.json 放在同一目录后运行。"
    exit 40
}

# 2. Node 检测
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if ($null -eq $nodeCmd) {
    if (-not $NoAutoInstallNode) {
        Show-Step "未检测到 Node.js,尝试用 winget 自动安装 Node LTS(可能弹出 UAC 确认)..."
        $wingetCmd = Get-Command winget.exe -ErrorAction SilentlyContinue
        if ($null -eq $wingetCmd) {
            Show-Error "未找到 winget,请手动安装 Node.js: https://nodejs.org"
            exit 4
        }
        & winget.exe install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
        if ($LASTEXITCODE -ne 0) {
            Show-Error "Node.js 安装失败(winget 退出码 $LASTEXITCODE)。可能原因:UAC 被拒绝 / 无管理员权限。"
            Write-Host "  请手动安装: https://nodejs.org,然后重新运行本脚本。"
            exit 5
        }
        # 刷新当前会话 PATH(新装的 node 不会自动出现在本会话)
        $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
        $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    }
    if ($null -eq $nodeCmd) {
        Show-Error "未检测到 Node.js。请安装 Node.js 22+: https://nodejs.org"
        Write-Host "  也可重新运行(不加 -NoAutoInstallNode)让脚本自动安装;装完后如仍找不到,请新开一个终端。"
        exit 3
    }
}

# 3. 版本检查
$nodeOut = & node.exe -v 2>$null | Select-Object -First 1
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($nodeOut)) {
    Show-Error "node -v 无输出。可能命中了 Windows 应用商店的 node 占位别名,请从 https://nodejs.org 安装真正的 Node.js。"
    exit 7
}
$verText = $nodeOut.TrimStart('v')
$nodeVer = $null
try { $nodeVer = [version]$verText } catch { }
if ($null -eq $nodeVer) {
    Show-Error "无法解析 Node 版本: '$nodeOut'"
    exit 7
}

# 最低版本: 参数 > package.json engines > 默认 22.12
$minText = $NodeMinVersion
if ([string]::IsNullOrWhiteSpace($minText)) {
    $minText = '22.12'
    try {
        $pkg = Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($pkg.engines -and $pkg.engines.node) {
            $m = [regex]::Match($pkg.engines.node, '(\d+(\.\d+){0,2})')
            if ($m.Success) { $minText = $m.Groups[1].Value }
        }
    } catch { }
}
$minVer = $null
try { $minVer = [version]$minText } catch { }
if ($null -eq $minVer) {
    Show-Error "无法解析最低版本: '$minText',请用形如 22.12 的格式"
    exit 7
}
if ($nodeVer -lt $minVer) {
    Show-Error "Node 版本过低:当前 v$verText,本工具要求 >= v$minText,请升级 Node.js。"
    exit 6
}
Show-Ok "Node.js 检测通过: v$verText (要求 >= v$minText)"

# 4. npm 检测
if ($null -eq (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Show-Error "找到 Node.js 但找不到 npm,请重新安装 Node.js。"
    exit 10
}

# 5. 镜像设置
if ($Registry -ne '') {
    $env:NPM_CONFIG_REGISTRY = $Registry
    Show-Step "使用 npm 镜像: $Registry"
}

# 6. 模式分支
if ($Mode -eq 'Global') {
    Show-Step "全局安装模式 (npm pack + npm install -g)..."
    Push-Location $root
    try {
        $pkg = Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        & npm.cmd pack --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) {
            Show-Error "npm pack 失败。请检查 package.json 是否有效。"
            exit 14
        }
        $tgz = Join-Path $root ("modrinth-manage-$($pkg.version).tgz")
        if (-not (Test-Path $tgz)) {
            $found = Get-ChildItem $root -Filter '*.tgz' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if ($null -eq $found) {
                Show-Error "npm pack 后未找到 .tgz 产物。"
                exit 14
            }
            $tgz = $found.FullName
        }
        & npm.cmd install -g --no-audit --no-fund $tgz
        if ($LASTEXITCODE -ne 0) {
            Show-Error "全局安装失败。首次安装需要联网下载依赖;国内网络建议加参数: -Registry https://registry.npmmirror.com"
            exit 15
        }
        Remove-Item $tgz -Force
        if ($RunTests) {
            & npm.cmd run test
            if ($LASTEXITCODE -ne 0) {
                Show-Error "测试未通过(退出码 $LASTEXITCODE)。注意:仓库当前没有测试文件,vitest 会因此报错,请先补充 tests/。"
                exit 21
            }
        }
    } catch {
        Show-Error "发生未预期的错误: $_"
        exit 1
    } finally {
        Pop-Location
    }
} else {
    Show-Step "链接模式 (npm ci + npm link)..."
    Push-Location $root
    try {
        if (-not $SkipInstall) {
            & npm.cmd ci --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) {
                if ($InstallFallback) {
                    Show-Step "npm ci 失败,改用 npm install 重试..."
                    & npm.cmd install --no-audit --no-fund
                    if ($LASTEXITCODE -ne 0) {
                        Show-Error "依赖安装失败(npm install 兜底也失败)。请手动排查,或加 -Registry https://registry.npmmirror.com"
                        exit 12
                    }
                } else {
                    Show-Error "依赖安装失败(npm ci)。可能网络问题;国内建议加参数: -Registry https://registry.npmmirror.com;或手动运行 npm ci"
                    exit 11
                }
            }
        }
        & npm.cmd link
        if ($LASTEXITCODE -ne 0) {
            Show-Error "创建全局链接失败,请检查 npm 配置(prefix 是否可写)。"
            exit 13
        }
        if ($RunTests) {
            & npm.cmd run test
            if ($LASTEXITCODE -ne 0) {
                Show-Error "测试未通过(退出码 $LASTEXITCODE)。注意:仓库当前没有测试文件,vitest 会因此报错,请先补充 tests/。"
                exit 21
            }
        }
    } catch {
        Show-Error "发生未预期的错误: $_"
        exit 1
    } finally {
        Pop-Location
    }
}

# 7. 自检
if (-not $NoVerify) {
    $cmd = Get-Command modrinth-manage -ErrorAction SilentlyContinue
    if ($null -eq $cmd) {
        Show-Error "安装后验证失败:modrinth-manage 未找到。请检查 %APPDATA%\npm 是否在 PATH 中(新终端一般自动生效)。"
        exit 20
    }
    & modrinth-manage --help *> $null
    if ($LASTEXITCODE -ne 0) {
        Show-Error "安装后验证失败:modrinth-manage 运行出错(退出码 $LASTEXITCODE)。"
        exit 20
    }
    Show-Ok "自检通过:modrinth-manage 可用"
}

# 8. 成功输出
Write-Host ''
Show-Ok '安装完成!'
Show-Step '用法示例:'
Write-Host '  modrinth-manage --help'
Write-Host '  modrinth-manage info <xxx.mrpack>'
if ($Mode -eq 'Global') {
    Show-Step '提示:全局安装模式下,本解压文件夹现在可以安全删除。'
} else {
    Show-Step '提示:链接模式下,本文件夹不可移动或删除(全局命令指向这里)。'
}
exit 0

# Diagnose-PCOpt.ps1 - READ-ONLY performance diagnosis for a Windows 10/11 PC (Phase 1).
# English comments only (Japanese comments break under Shift-JIS PowerShell).
#
# Changes nothing on the system. It only reads CIM/WMI, registry, event logs, browser JSON settings,
# folder sizes, and runs pings / DNS lookups / a short Cloudflare speed test.
# Output: %USERPROFILE%\PCOpt-Backup\<yyyyMMdd-HHmmss>\<Label>.json (+ registry / power plan exports
# for a later rollback when Label is "before"). Run again with -Label after for the Before/After table.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File Diagnose-PCOpt.ps1 [-Label before|after] [-SkipSpeed] [-OutDir <dir>]

param(
  [string]$Label = 'before',
  [switch]$SkipSpeed,
  [string]$OutDir = ''
)
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
if (-not $OutDir) { $OutDir = Join-Path $env:USERPROFILE ("PCOpt-Backup\" + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$R = [ordered]@{ label = $Label; taken = (Get-Date).ToString('s'); host = $env:COMPUTERNAME }

function Stat($arr) {
  $v = @($arr | Where-Object { $_ -ne $null } | Sort-Object)
  if ($v.Count -eq 0) { return $null }
  $mid = $v[[int][math]::Floor(($v.Count - 1) / 2)]
  return [ordered]@{ n = $v.Count; median = [math]::Round($mid, 1); min = [math]::Round($v[0], 1); max = [math]::Round($v[-1], 1) }
}
function PingStats($target, $count = 20, $timeout = 1000) {
  $p = New-Object System.Net.NetworkInformation.Ping
  $ok = @(); $err = 0
  for ($i = 0; $i -lt $count; $i++) {
    try { $r = $p.Send($target, $timeout); if ($r.Status -eq 'Success') { $ok += [double]$r.RoundtripTime } else { $err++ } } catch { $err++ }
    Start-Sleep -Milliseconds 200
  }
  $s = Stat $ok; if (-not $s) { $s = [ordered]@{} }; $s.errors = $err; $s.target = "$target"; return $s
}
function DirMB($path) {
  if (-not (Test-Path -LiteralPath $path)) { return $null }
  $sum = (Get-ChildItem -LiteralPath $path -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  return [math]::Round(($sum / 1MB), 1)
}

# ---------- 1. hardware / OS / storage ----------
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$bat = @(Get-CimInstance Win32_Battery)
$R.hw = [ordered]@{
  os = "$($os.Caption) $($os.Version) build $($os.BuildNumber)"
  cpu = $cpu.Name.Trim(); cores = $cpu.NumberOfCores; threads = $cpu.NumberOfLogicalProcessors
  cpuLoadPct = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
  ramGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
  ramFreeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
  commitUsedGB = [math]::Round(($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / 1MB, 1)
  commitLimitGB = [math]::Round($os.TotalVirtualMemorySize / 1MB, 1)
  isLaptop = ($bat.Count -gt 0)
  battery = @($bat | ForEach-Object { [ordered]@{ charge = $_.EstimatedChargeRemaining; status = $_.BatteryStatus } })
  model = "$($cs.Manufacturer) $($cs.Model)"
  lastBoot = $os.LastBootUpTime.ToString('s')
  uptimeDays = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalDays, 1)
  fastStartup = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power' -Name HiberbootEnabled).HiberbootEnabled
  powerScheme = ((powercfg /getactivescheme) -join ' ').Trim()
}
$R.gpu = @(Get-CimInstance Win32_VideoController | ForEach-Object { [ordered]@{
  name = $_.Name; driver = $_.DriverVersion; driverDate = "$($_.DriverDate)"; refreshHz = $_.CurrentRefreshRate; maxHz = $_.MaxRefreshRate
  res = "$($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution)"; status = $_.Status } })
$R.drives = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [ordered]@{
  id = $_.DeviceID; sizeGB = [math]::Round($_.Size / 1GB, 1); freeGB = [math]::Round($_.FreeSpace / 1GB, 1)
  freePct = [math]::Round(100 * $_.FreeSpace / $_.Size, 1) } })
$R.physicalDisks = @(Get-PhysicalDisk | ForEach-Object {
  $rc = $_ | Get-StorageReliabilityCounter
  [ordered]@{ name = $_.FriendlyName; media = "$($_.MediaType)"; bus = "$($_.BusType)"; health = "$($_.HealthStatus)"; op = "$($_.OperationalStatus)"
    sizeGB = [math]::Round($_.Size / 1GB, 0); wearPct = $rc.Wear; tempC = $rc.Temperature; readErr = $rc.ReadErrorsUncorrected } })
$R.trim = ((fsutil behavior query DisableDeleteNotify) -join ' | ')
$R.pnpProblems = @(Get-CimInstance Win32_PnPEntity | Where-Object { $_.ConfigManagerErrorCode -ne 0 } | ForEach-Object {
  [ordered]@{ name = $_.Name; code = $_.ConfigManagerErrorCode; cls = $_.PNPClass } })
$since = (Get-Date).AddDays(-14)
$sysEv = Get-WinEvent -FilterHashtable @{ LogName = 'System'; StartTime = $since; Level = 1, 2, 3 } -MaxEvents 20000
$R.gpuDriverEvents14d = @($sysEv | Where-Object { $_.ProviderName -match 'nvlddmkm|amdkmdag|amdwddmg|igfx|Display' } | Group-Object ProviderName, Id |
  ForEach-Object { [ordered]@{ key = $_.Name; count = $_.Count; last = ($_.Group[0].TimeCreated).ToString('s') } })
$R.criticalEvents14d = @($sysEv | Where-Object { $_.Level -eq 1 } | Group-Object ProviderName, Id |
  ForEach-Object { [ordered]@{ key = $_.Name; count = $_.Count; last = ($_.Group[0].TimeCreated).ToString('s') } })
$R.topSysErrors14d = @($sysEv | Where-Object { $_.Level -le 2 } | Group-Object ProviderName, Id | Sort-Object Count -Descending | Select-Object -First 10 |
  ForEach-Object { [ordered]@{ key = $_.Name; count = $_.Count; last = ($_.Group[0].TimeCreated).ToString('s'); msg = ("$($_.Group[0].Message)" -split "`n")[0] } })
$R.wheaEvents14d = @($sysEv | Where-Object { $_.ProviderName -eq 'Microsoft-Windows-WHEA-Logger' }).Count

$procs = Get-Process
$R.procCount = @($procs).Count
$R.topByPrivate = @($procs | Group-Object ProcessName | ForEach-Object {
  [ordered]@{ name = $_.Name; n = $_.Count; wsMB = [math]::Round((($_.Group | Measure-Object WorkingSet64 -Sum).Sum) / 1MB, 0)
    privMB = [math]::Round((($_.Group | Measure-Object PrivateMemorySize64 -Sum).Sum) / 1MB, 0)
    cpuSec = [math]::Round((($_.Group | Measure-Object CPU -Sum).Sum), 0)
    handles = ($_.Group | Measure-Object HandleCount -Sum).Sum } } | Sort-Object { $_.privMB } -Descending | Select-Object -First 25)
$R.topByCpuLifetime = @($procs | Group-Object ProcessName | ForEach-Object { [ordered]@{ name = $_.Name; cpuSec = [math]::Round((($_.Group | Measure-Object CPU -Sum).Sum), 0) } } |
  Sort-Object { $_.cpuSec } -Descending | Select-Object -First 15)
$R.highHandles = @($procs | Where-Object { $_.HandleCount -gt 5000 } | Sort-Object HandleCount -Descending | Select-Object -First 12 |
  ForEach-Object { [ordered]@{ name = $_.ProcessName; pid = $_.Id; handles = $_.HandleCount; prio = "$($_.PriorityClass)"; startedH = [math]::Round(((Get-Date) - $_.StartTime).TotalHours, 1) } })
# 5-second CPU sample (what is busy right now, not lifetime)
$c1 = @{}; $procs | ForEach-Object { $c1[$_.Id] = $_.CPU }
Start-Sleep -Seconds 5
$R.cpuNow5s = @(Get-Process | ForEach-Object { if ($c1.ContainsKey($_.Id)) { [pscustomobject]@{ name = $_.ProcessName; pid = $_.Id; pctOneCore = [math]::Round(100 * ($_.CPU - $c1[$_.Id]) / 5, 0) } } } |
  Where-Object { $_.pctOneCore -ge 5 } | Sort-Object pctOneCore -Descending | Select-Object -First 12)

# ---------- 2. network ----------
$R.wifi = ((netsh wlan show interfaces) -join "`n")
$R.adapters = @(Get-NetAdapter | Where-Object Status -eq 'Up' | ForEach-Object { [ordered]@{
  name = $_.Name; desc = $_.InterfaceDescription; link = $_.LinkSpeed; media = "$($_.PhysicalMediaType)"; driver = $_.DriverVersionString; driverDate = $_.DriverDate } })
$route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1
$gw = $route.NextHop
$R.gateway = $gw
$R.ipv6Route = [bool](Get-NetRoute -DestinationPrefix '::/0' | Select-Object -First 1)
$R.mtu = ((netsh interface ipv4 show subinterfaces) -join "`n")
$R.dns = @(Get-DnsClientServerAddress | Where-Object { $_.ServerAddresses.Count -gt 0 } | ForEach-Object { "$($_.InterfaceAlias) | $($_.AddressFamily) | $($_.ServerAddresses -join ',')" })
$R.rsc = @(Get-NetAdapterRsc | ForEach-Object { "$($_.Name) v4=$($_.IPv4Enabled) v6=$($_.IPv6Enabled)" })
$R.nicAdvanced = @(Get-NetAdapter | Where-Object Status -eq 'Up' | Get-NetAdapterAdvancedProperty |
  Where-Object { $_.DisplayName -match 'Power|Roam|Green|Energy|EEE|Sleep|Band|Preferred|Throughput|MIMO|Wake|Interrupt|Flow|Speed|Duplex' } |
  ForEach-Object { "$($_.Name) | $($_.DisplayName) = $($_.DisplayValue)" })
$R.nicPowerMgmt = @(Get-NetAdapter | Where-Object Status -eq 'Up' | Get-NetAdapterPowerManagement | ForEach-Object { "$($_.Name) AllowComputerToTurnOff=$($_.AllowComputerToTurnOffDevice)" })
$R.doPolicyMode = (Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DeliveryOptimization' -Name DODownloadMode).DODownloadMode
$R.doUserMode = (Get-ItemProperty 'Registry::HKEY_USERS\S-1-5-20\Software\Microsoft\Windows\CurrentVersion\DeliveryOptimization\Settings' -Name DownloadMode).DownloadMode
$R.doPerf = (Get-DeliveryOptimizationPerfSnapThisMonth | Out-String).Trim()

# idle traffic (10 s)
$a1 = Get-NetAdapterStatistics
Start-Sleep -Seconds 10
$a2 = Get-NetAdapterStatistics
$R.idleTraffic = @($a2 | Where-Object { $_.ReceivedBytes -gt 0 } | ForEach-Object { $n = $_.Name; $p = $a1 | Where-Object Name -eq $n
  [ordered]@{ name = $n; rxKBps = [math]::Round(($_.ReceivedBytes - $p.ReceivedBytes) / 10 / 1KB, 1); txKBps = [math]::Round(($_.SentBytes - $p.SentBytes) / 10 / 1KB, 1) } })
$R.tcpByProcess = @(Get-NetTCPConnection -State Established | Group-Object OwningProcess | Sort-Object Count -Descending | Select-Object -First 12 |
  ForEach-Object { $pp = Get-Process -Id ([int]$_.Name); "$($pp.ProcessName) ($($_.Name)): $($_.Count) conns" })

$R.pingGw = if ($gw) { PingStats $gw 30 } else { $null }
$R.ping1111 = PingStats '1.1.1.1' 30
$R.ping8888 = PingStats '8.8.8.8' 20
$R.pingV6 = if ($R.ipv6Route) { PingStats '2606:4700:4700::1111' 20 } else { $null }
$dnsU = @(); $dnsUErr = 0
foreach ($h in 'www.google.com', 'www.yahoo.co.jp', 'github.com', 'www.amazon.co.jp', 'www.cloudflare.com', 'claude.ai', 'www.nicovideo.jp', 'www.youtube.com', 'www.apple.com', 'www.rakuten.co.jp', 'www.nhk.or.jp', 'www.microsoft.com') {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $res = Resolve-DnsName $h -DnsOnly -NoHostsFile -QuickTimeout -Type A
  if ($res) { $dnsU += $sw.Elapsed.TotalMilliseconds } else { $dnsUErr++ }
}
$R.dnsMs = Stat $dnsU; if ($R.dnsMs) { $R.dnsMs.errors = $dnsUErr }

if (-not $SkipSpeed) {
  $curl = (Get-Command curl.exe).Source
  $down = @(); $up = @()
  for ($i = 0; $i -lt 3; $i++) {
    $o = & $curl -s -o NUL -w '%{speed_download}' --max-time 30 'https://speed.cloudflare.com/__down?bytes=50000000'
    if ($o) { $down += [double]$o * 8 / 1e6 }
  }
  $upFile = Join-Path $env:TEMP 'pcopt-up.bin'
  $buf = New-Object byte[] (10MB); (New-Object Random).NextBytes($buf); [IO.File]::WriteAllBytes($upFile, $buf)
  for ($i = 0; $i -lt 3; $i++) {
    $o = & $curl -s -o NUL -w '%{speed_upload}' --max-time 30 -X POST --data-binary "@$upFile" 'https://speed.cloudflare.com/__up'
    if ($o) { $up += [double]$o * 8 / 1e6 }
  }
  Remove-Item $upFile -Force
  $R.downMbps = Stat $down; $R.upMbps = Stat $up
  # bufferbloat: ping gateway and 1.1.1.1 while a 300 MB download runs
  $job = Start-Job -ScriptBlock { param($c) & $c -s -o NUL --max-time 25 'https://speed.cloudflare.com/__down?bytes=300000000' } -ArgumentList $curl
  Start-Sleep -Seconds 2
  $R.loadedPingGw = if ($gw) { PingStats $gw 20 } else { $null }
  $R.loadedPing1111 = PingStats '1.1.1.1' 20
  Stop-Job $job; Remove-Job $job -Force
}

# ---------- 3. browsers ----------
$R.browserProcs = @()
foreach ($bn in 'chrome', 'msedge', 'brave', 'firefox') {
  $bp = @(Get-CimInstance Win32_Process -Filter "Name='$bn.exe'")
  if ($bp.Count -eq 0) { continue }
  $groups = $bp | ForEach-Object {
    $cl = "$($_.CommandLine)"; $t = 'browser'
    if ($cl -match '--type=([a-z-]+)') { $t = $Matches[1] }
    if ($t -eq 'renderer' -and $cl -match '--extension-process') { $t = 'renderer-extension' }
    if ($t -eq 'utility' -and $cl -match '--utility-sub-type=([\w.]+)') { $t = 'utility:' + $Matches[1] }
    $gp = Get-Process -Id $_.ProcessId
    [pscustomobject]@{ t = $t; ws = $gp.WorkingSet64; pv = $gp.PrivateMemorySize64 }
  } | Group-Object t
  $R.browserProcs += [ordered]@{ browser = $bn; total = $bp.Count; byType = @($groups | ForEach-Object {
    [ordered]@{ type = $_.Name; n = $_.Count; wsMB = [math]::Round((($_.Group | Measure-Object ws -Sum).Sum) / 1MB, 0); privMB = [math]::Round((($_.Group | Measure-Object pv -Sum).Sum) / 1MB, 0) } }) }
}
$R.browserProfiles = @()
$roots = [ordered]@{ chrome = "$env:LOCALAPPDATA\Google\Chrome\User Data"; msedge = "$env:LOCALAPPDATA\Microsoft\Edge\User Data" }
foreach ($k in $roots.Keys) {
  $root = $roots[$k]; if (-not (Test-Path $root)) { continue }
  $ls = Get-Content "$root\Local State" -Raw -Encoding UTF8 | ConvertFrom-Json
  $rootCaches = [ordered]@{}
  foreach ($d in 'GrShaderCache', 'ShaderCache', 'GraphiteDawnCache', 'component_crx_cache', 'optimization_guide_model_store', 'OptGuideOnDeviceModel', 'Crashpad') { $rootCaches[$d] = DirMB "$root\$d" }
  $profs = Get-ChildItem $root -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'Preferences') }
  $pl = @()
  foreach ($pd in $profs) {
    $pref = Get-Content (Join-Path $pd.FullName 'Preferences') -Raw -Encoding UTF8 | ConvertFrom-Json
    $sp = Get-Content (Join-Path $pd.FullName 'Secure Preferences') -Raw -Encoding UTF8 | ConvertFrom-Json
    $exts = @()
    $settings = $sp.extensions.settings; if (-not $settings) { $settings = $pref.extensions.settings }
    if ($settings) { foreach ($e in $settings.PSObject.Properties) {
      $v = $e.Value; if ($v.location -in 5, 10) { continue } # 5=component, 10=external component
      $nm = $v.manifest.name
      if (-not $nm) { $mf = Get-ChildItem (Join-Path $pd.FullName "Extensions\$($e.Name)") -Directory | Select-Object -Last 1
        if ($mf) { $nm = (Get-Content (Join-Path $mf.FullName 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).name } }
      $on = -not ($v.disable_reasons) -and ($v.state -ne 0)
      $exts += "$nm | enabled=$on | loc=$($v.location) | $($e.Name)" } }
    $c = [ordered]@{}
    foreach ($d in 'Cache', 'Code Cache', 'GPUCache', 'Service Worker\CacheStorage', 'DawnGraphiteCache', 'DawnWebGPUCache') { $c[$d] = DirMB (Join-Path $pd.FullName $d) }
    $pl += [ordered]@{ dir = $pd.Name; name = $pref.profile.name; caches = $c; extensions = $exts; preload = $pref.net.network_prediction_options }
  }
  $R.browserProfiles += [ordered]@{ browser = $k
    memorySaver = $ls.performance_tuning.high_efficiency_mode.state; backgroundMode = $ls.background_mode.enabled
    hwAccel = $ls.hardware_acceleration_mode.enabled; metrics = $ls.user_experience_metrics.reporting_enabled
    rootCachesMB = $rootCaches; profiles = $pl }
}

# ---------- 4. input latency ----------
$R.usbPower = @()
Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Enum\USB' | ForEach-Object { Get-ChildItem $_.PSPath } | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.Service -match 'HidUsb|usbaudio|BTHUSB|usbccgp|WUDFRd') {
    $dp = Join-Path $_.PSPath 'Device Parameters'
    $epm = (Get-ItemProperty $dp -Name EnhancedPowerManagementEnabled).EnhancedPowerManagementEnabled
    $ss = (Get-ItemProperty $dp -Name SelectiveSuspendEnabled).SelectiveSuspendEnabled
    $nm = "$($p.FriendlyName)"; if (-not $nm) { $nm = ("$($p.DeviceDesc)" -replace '^@.*;', '') }
    $R.usbPower += "$nm | svc=$($p.Service) | EPM=$epm SS=$ss | $($_.PSChildName)" } }
$R.usbSelectiveSuspend = ((powercfg /qh SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226) -join ' ' -replace '\s+', ' ')
$hookPattern = 'Nahimic|A-Volute|SteelSeries|iCUE|Corsair|Razer|Synapse|LGHUB|lghub|Logi|SetPoint|Armoury|ROG|Dragon|RGB|Overlay|GameBar|Discord|NVIDIA Share|nvcontainer|RTSS|Afterburner|AutoHotkey|PowerToys|Voice|Dictation|Wacom|X-Mouse|Sound Blaster|RtkAud|Waves|MaxxAudio|DTS|Dolby|Elan|Synaptics|Panasonic|PCTune|Quick ?Boot'
$R.hookCandidates = @($procs | Where-Object { $_.ProcessName -match $hookPattern -or $_.Path -match $hookPattern } | Group-Object ProcessName |
  ForEach-Object { $g = $_.Group[0]; "$($_.Name) x$($_.Count) | prio=$($g.PriorityClass) handles=$(($_.Group | Measure-Object HandleCount -Sum).Sum) privMB=$([math]::Round((($_.Group | Measure-Object PrivateMemorySize64 -Sum).Sum)/1MB,0)) | $($g.Path)" })
$R.mpoOverlayTestMode = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\Dwm' -Name OverlayTestMode).OverlayTestMode
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System; using System.Runtime.InteropServices;
public class PcOptDisp {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)] public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmDeviceName; public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields;
    public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput; public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmFormName; public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight; }
  [DllImport("user32.dll", CharSet=CharSet.Ansi)] public static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
  public static string Info(string dev) { var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
    if (!EnumDisplaySettings(dev, -1, ref dm)) return dev + " ?"; int cur = dm.dmDisplayFrequency; int max = cur; int w = dm.dmPelsWidth, h = dm.dmPelsHeight;
    for (int i = 0; EnumDisplaySettings(dev, i, ref dm); i++) { if (dm.dmPelsWidth == w && dm.dmPelsHeight == h && dm.dmDisplayFrequency > max) max = dm.dmDisplayFrequency; }
    return dev + " " + w + "x" + h + " current=" + cur + "Hz maxAtThisRes=" + max + "Hz"; } }
'@
$R.refresh = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { [PcOptDisp]::Info($_.DeviceName) + " primary=" + $_.Primary })

# ---------- 5. startup / resident / tasks / services ----------
$approved = @{}
foreach ($k in 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32') {
  $p = Get-ItemProperty $k; if ($p) { $p.PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' } | ForEach-Object { $approved[$_.Name] = ($_.Value[0] -band 1) -eq 1 } } }
$R.startup = @(Get-CimInstance Win32_StartupCommand | ForEach-Object { "$($_.Name) | $($_.Location) | disabled=$($approved[$_.Name]) | $($_.Command)" })
$R.tasks = @(Get-ScheduledTask | Where-Object { $_.State -ne 'Disabled' -and $_.TaskPath -notmatch '^\\Microsoft\\' } | ForEach-Object {
  $i = $_ | Get-ScheduledTaskInfo
  "$($_.TaskPath)$($_.TaskName) | $($_.State) | last=$($i.LastRunTime) | $(($_.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join ' ; ')" })
$R.services3p = @(Get-CimInstance Win32_Service | Where-Object { $_.StartMode -eq 'Auto' -and $_.PathName -notmatch '(?i)\\Windows\\(system32|SysWOW64)\\' -and $_.PathName -notmatch '(?i)Windows Defender' } |
  ForEach-Object { "$($_.Name) | $($_.State) | $($_.DisplayName) | $($_.PathName)" })

# ---------- 6. pagefile / NTFS / temp ----------
$R.pagefileAuto = $cs.AutomaticManagedPagefile
$R.pagefile = @(Get-CimInstance Win32_PageFileUsage | ForEach-Object { "$($_.Name) alloc=$($_.AllocatedBaseSize)MB used=$($_.CurrentUsage)MB peak=$($_.PeakUsage)MB" })
$R.fsLastAccess = ((fsutil behavior query disablelastaccess) -join ' ')
$R.fsMemoryUsage = ((fsutil behavior query memoryusage) -join ' ')
$R.tempMB = [ordered]@{ userTemp = DirMB $env:TEMP; winTemp = DirMB "$env:WINDIR\Temp"; softwareDist = DirMB "$env:WINDIR\SoftwareDistribution\Download"
  crashDumps = DirMB "$env:LOCALAPPDATA\CrashDumps"; werQueue = DirMB "$env:ProgramData\Microsoft\Windows\WER"; d3dSCache = DirMB "$env:LOCALAPPDATA\D3DSCache"
  nvCache = DirMB "$env:LOCALAPPDATA\NVIDIA\DXCache"; recycleC = DirMB 'C:\$Recycle.Bin' }
$R.tdrDelay = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers' -Name TdrDelay).TdrDelay
$R.backgroundNow = @(Get-Process | Where-Object { $_.ProcessName -match 'TiWorker|TrustedInstaller|MoUsoCoreWorker|wuauclt|MsMpEng|SearchIndexer|OneDrive|Resilio|rslsync|Dropbox|GoogleDrive|ollama|llama|ffmpeg' } |
  ForEach-Object { "$($_.ProcessName) cpuSec=$([math]::Round($_.CPU,0)) privMB=$([math]::Round($_.PrivateMemorySize64/1MB,0))" })

$json = Join-Path $OutDir "$Label.json"
$R | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 $json
if ($Label -eq 'before') {
  # read-only exports kept for Rollback-PCOpt.ps1
  reg export 'HKCU\Software\Microsoft\Windows\CurrentVersion\Run' (Join-Path $OutDir 'HKCU-Run.reg') /y | Out-Null
  reg export 'HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved' (Join-Path $OutDir 'HKCU-StartupApproved.reg') /y | Out-Null
  reg export 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' (Join-Path $OutDir 'HKLM-Run.reg') /y | Out-Null
  $guid = ((powercfg /getactivescheme) -join ' ') -replace '.*:\s*([0-9a-fA-F-]{36}).*', '$1'
  powercfg /export (Join-Path $OutDir 'powerplan.pow') $guid | Out-Null
  Get-ScheduledTask | Where-Object { $_.TaskPath -notmatch '^\\Microsoft\\' } | Select-Object TaskPath, TaskName, State | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $OutDir 'tasks-state.json')
}
Write-Output "WROTE $json"

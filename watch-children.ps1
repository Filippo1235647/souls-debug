param([string]$ShellPids, [string]$Names)
# Souls Debug helper (Windows): reports programs started directly by the given terminal shells.
# It covers the commands VS Code's shell integration misses (for example the first command the
# "Run Python File" button sends to a brand-new terminal).
# Output lines:  START <shellPid> <childPid> <name>   and   EXIT <shellPid> <childPid> <exitCode>
# Accept commas and spaces as separators. Note: PowerShell variable names ignore case, so the
# list must not be called $names (that is the [string] parameter $Names, which would re-join it).
$shells = $ShellPids -split '[,\s]+' | Where-Object { $_ } | ForEach-Object { [int]$_ }
$wanted = @($Names.ToLower() -split '[,\s]+' | Where-Object { $_ })
$filter = ($shells | ForEach-Object { "ParentProcessId=$_" }) -join ' OR '
$running = @{}
$seen = @{}
while ($true) {
  try {
    foreach ($k in Get-CimInstance Win32_Process -Filter $filter -ErrorAction Stop) {
      $id = [int]$k.ProcessId
      if ($seen.ContainsKey($id)) { continue }
      $seen[$id] = $true
      $n = [IO.Path]::GetFileNameWithoutExtension($k.Name).ToLower()
      if ($wanted -notcontains $n) { continue }
      $p = Get-Process -Id $id -ErrorAction SilentlyContinue
      if (-not $p) { continue }
      # Opening the handle now keeps the exit code readable after the process ends.
      try { $null = $p.Handle } catch { continue }
      $running[$id] = @{ Proc = $p; Shell = [int]$k.ParentProcessId }
      [Console]::Out.WriteLine("START $($k.ParentProcessId) $id $n")
      [Console]::Out.Flush()
    }
  } catch { }
  foreach ($id in @($running.Keys)) {
    $r = $running[$id]
    if ($r.Proc.HasExited) {
      [Console]::Out.WriteLine("EXIT $($r.Shell) $id $($r.Proc.ExitCode)")
      [Console]::Out.Flush()
      $running.Remove($id)
    }
  }
  Start-Sleep -Milliseconds 250
}

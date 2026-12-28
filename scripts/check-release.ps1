# External client. It can operate only windows whose PID matches the child
# launched here with --trial. No desktop-wide clicks, keys, screenshots or clipboard.
[CmdletBinding()]
param([ValidateRange(1,10)][int]$Runs=1,[switch]$Handoff,[switch]$Skills,[switch]$NameReminder)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$base=Split-Path -Parent $PSScriptRoot
$exe=(Resolve-Path (Join-Path $base 'release\可可龙.exe')).Path
$checks=Join-Path $base '.local\check'
New-Item -ItemType Directory -Path $checks -Force | Out-Null
$element=[System.Windows.Automation.AutomationElement]
$children=[System.Windows.Automation.TreeScope]::Children
$desc=[System.Windows.Automation.TreeScope]::Descendants

function Wait-ForElement {
    param([scriptblock]$Query,[string]$Purpose,[int]$Limit=9000)
    $clock=[Diagnostics.Stopwatch]::StartNew()
    do {
        if($script:process.HasExited) {throw "Trial exited early during $Purpose"}
        try {
            $match=& $Query
            if($null -ne $match){return $match}
        } catch [System.Windows.Automation.ElementNotAvailableException] {}
        Start-Sleep -Milliseconds 40
    } while($clock.ElapsedMilliseconds -lt $Limit)
    throw "Timed out at $Purpose"
}
function Get-TrialControl {
    param([string]$Id,[switch]$IncludeDisabled,[int]$Limit=9000)
    $wanted=[System.Windows.Automation.PropertyCondition]::new($element::AutomationIdProperty,$Id)
    Wait-ForElement {
        $windows=$element::RootElement.FindAll($children,$script:onlyTrial)
        foreach($window in $windows) {
            $item=$window.FindFirst($desc,$wanted)
            if($null -ne $item -and $item.Current.ProcessId -eq $script:process.Id -and ($IncludeDisabled -or $item.Current.IsEnabled) -and !$item.Current.IsOffscreen) {return $item}
        }
    } $Id $Limit
}
function Invoke-TrialButton {
    param([string]$Id)
    $button=Get-TrialControl $Id
    $invoke=$button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $invoke.Invoke()
}
function Set-TrialText {
    param([string]$Id,[string]$Value)
    $inputControl=Get-TrialControl $Id
    $provider=$inputControl.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $provider.SetValue($Value)
    if($provider.Current.Value.Trim() -ne $Value){throw "ValuePattern failed: $Id"}
}
function Wait-ForRecord {
    param([string]$Title)
    $find=[System.Windows.Automation.PropertyCondition]::new($element::NameProperty,$Title)
    $null=Wait-ForElement {
        foreach($window in $element::RootElement.FindAll($children,$script:onlyTrial)){
            foreach($record in $window.FindAll($desc,$find)){
                if($record.Current.AutomationId.StartsWith('record-') -and !$record.Current.IsOffscreen){return $record}
            }
        }
    } 'saved record'
}
function Switch-TrialCheckbox {
    param([string]$Id)
    $box=Get-TrialControl $Id
    $toggle=$box.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    $toggle.Toggle()
}
function Set-TrialAgentScope {
    $selector=Get-TrialControl 'edit-access'
    $list=$selector.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
    $list.Expand()
    $items=$selector.FindAll($desc,[System.Windows.Automation.PropertyCondition]::new(
        $element::ControlTypeProperty,[System.Windows.Automation.ControlType]::ListItem))
    if($items.Count -ne 3 -or $items[1].Current.Name -ne '已授权 Agent'){throw 'Unknown scope options'}
    $items[1].GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
    $list.Collapse()
    if(!$items[1].GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected){throw 'Failed to select authorized agents'}
}
function Invoke-TrialSkill {
    param([string]$FolderPath)
    $dir=Join-Path $FolderPath 'Library/test-client/skills/review-flow'
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    $source=Join-Path $dir 'SKILL.md'
    $body="---`nname: review-flow`ndescription: Review the main flow.`n---`n核对主流程和异常反馈。"
    [IO.File]::WriteAllText($source,$body,[Text.UTF8Encoding]::new($false))
    $absolute=(Resolve-Path -LiteralPath $source).Path.ToLowerInvariant()
    $digest=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($absolute))).ToLowerInvariant()
    $null=Get-TrialControl 'view-skills' -Limit 23000
    Invoke-TrialButton 'view-skills'
    Invoke-TrialButton "inspect-$digest"
    $preview=Get-TrialControl 'skill-source'
    $value=$preview.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current
    if(!$value.IsReadOnly -or $value.Value.Replace("`r","") -cne $body){throw 'Unexpected preview'}
    Invoke-TrialButton 'confirm-import'
    Wait-ForRecord 'review-flow'
    if([IO.File]::ReadAllText($source) -cne $body){throw 'Changed source file'}
    Write-Output 'PASS shipped skill reminder, source preview, explicit import and unmodified original'
}
function Invoke-TrialHandoff {
    param([string]$FolderPath,[string]$Mode)
    if($Mode -ne 'handoff'){
        Invoke-TrialButton 'nav-settings'
        $selector=Get-TrialControl 'show-text'
        $list=$selector.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
        $list.Expand()
        $items=$selector.FindAll($desc,[System.Windows.Automation.PropertyCondition]::new(
            $element::ControlTypeProperty,[System.Windows.Automation.ControlType]::ListItem))
        if($items.Count -ne 3 -or $items[1].Current.Name -ne '简短预览' -or $items[2].Current.Name -ne '完整显示'){throw 'Unknown preview options'}
        $index=if($Mode -eq 'short-name'){2}else{1}
        $items[$index].GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
        Start-Sleep -Milliseconds 200
    }
    Invoke-TrialButton 'nav-links'
    Invoke-TrialButton 'new-link'
    Switch-TrialCheckbox 'link-propose'
    Switch-TrialCheckbox 'link-hook'
    Invoke-TrialButton 'grant'
    Invoke-TrialButton 'install-client'
    $config=Join-Path $FolderPath 'Library\test-client\config.toml'
    $null=Wait-ForElement {if (Test-Path -LiteralPath $config) {return $true}} 'sandbox connection A'
    Invoke-TrialButton 'new-link'
    Invoke-TrialButton 'grant'
    Invoke-TrialButton 'install-client'
    $null=Wait-ForElement {if (@(Select-String -LiteralPath $config -Pattern '^# COCLON .+ BEGIN').Count -eq 2){return $true}} 'sandbox connection B'
    $tool=Join-Path $PSScriptRoot 'release-client.py'
    $operation=if($Mode -eq 'personal'){'submit-personal'}elseif($Mode -eq 'short-name'){'submit-name'}else{'submit'}
    if($Mode -eq 'short-name'){
        Invoke-TrialButton 'nav-pending'
        $submitted=[Diagnostics.Stopwatch]::StartNew()
    }
    & python -B $tool $FolderPath $operation
    if($LASTEXITCODE -ne 0){throw 'A or B integration failed'}
    $wait=[Diagnostics.Stopwatch]::StartNew()
    if($Mode -eq 'quick'){
        $wanted=[System.Windows.Automation.PropertyCondition]::new($element::NameProperty,'仅自己保存')
        $quick=Wait-ForElement {
            foreach($window in $element::RootElement.FindAll($children,$script:onlyTrial)){
                $button=$window.FindFirst($desc,$wanted)
                if($null -ne $button -and $button.Current.ProcessId -eq $script:process.Id -and $button.Current.IsEnabled){return $button}
            }
        } 'one-click private save'
        $script:deliveryMs=$wait.ElapsedMilliseconds
        $quick.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        $null=Get-TrialControl 'undo-receipt'
        Invoke-TrialButton 'nav-judgment'
        Wait-ForRecord '以后剪辑短片时，我偏好自然的现场声。'
        & python -B $tool $FolderPath 'private'
        if($LASTEXITCODE -ne 0){throw 'Private content leaked'}
        Invoke-TrialButton 'undo-receipt'
        Invoke-TrialButton 'nav-pending'
        Wait-ForRecord '以后剪辑短片时，我偏好自然的现场声。'
        Write-Output "PASS optional short preview, one-click private save, undo. Stop return to button $script:deliveryMs ms"
        return
    }
    $null=Get-TrialControl 'review-alert'
    $script:deliveryMs=$wait.ElapsedMilliseconds
    if($Mode -in @('personal','short-name')){
        $expected=if($Mode -eq 'short-name'){'我叫小周'}else{'我慢慢意识到，允许停顿会给彼此更多思考空间。'}
        if($Mode -eq 'short-name'){$script:deliveryMs=$submitted.ElapsedMilliseconds}
        $popupFound=$false
        $nameVisible=$false
        foreach($window in $element::RootElement.FindAll($children,$script:onlyTrial)){
            if($window.Current.Name -ne '可可龙提醒'){continue}
            $popupFound=$true
            foreach($el in $window.FindAll($desc,[System.Windows.Automation.Condition]::TrueCondition)){
                if($el.Current.Name -match '停顿|仅自己保存'){throw 'Unexpected disclosure or unreviewed save'}
                if($el.Current.Name -eq $expected){$nameVisible=$true}
            }
        }
        if(!$popupFound){throw 'Missing reminder window'}
        if($Mode -eq 'short-name' -and !$nameVisible){throw 'Opted-in full name preview not shown'}
        Invoke-TrialButton 'review-alert'
        $edit=Get-TrialControl 'edit-body'
        if($edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value.Trim() -ne $expected){throw 'Unexpected personal suggestion'}
        $chooser=Get-TrialControl 'edit-access' -IncludeDisabled
        if($chooser.Current.IsEnabled){throw 'Personal access must be locked'}
        Invoke-TrialButton 'commit'
        $null=Get-TrialControl 'undo-receipt'
        Invoke-TrialButton 'nav-judgment'
        Wait-ForRecord $expected
        & python -B $tool $FolderPath 'private'
        if($LASTEXITCODE -ne 0){throw 'Personal content leaked'}
        if($Mode -eq 'short-name'){
            Write-Output "PASS explicit short name with no Stop, full preview and private review. Test client start to visible review button $script:deliveryMs ms"
        }else{Write-Output "PASS hidden personal preview, locked private scope. Stop return to button $script:deliveryMs ms"}
        return
    }
    Invoke-TrialButton 'review-alert'
    $edit=Get-TrialControl 'edit-body'
    $text=$edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
    if ($text.Trim() -ne '以后剪辑短片时，我偏好自然的现场声。'){throw 'Unexpected original input'}
    Set-TrialText 'edit-body' '短片转场时保留现场声，人物对白除外。'
    Set-TrialAgentScope
    Invoke-TrialButton 'commit'
    $null=Get-TrialControl 'undo-receipt'
    & python -B $tool $FolderPath 'edited'
    if($LASTEXITCODE -ne 0){throw 'B received an unexpected version'}
    Invoke-TrialButton 'undo-receipt'
    Invoke-TrialButton 'nav-pending'
    Wait-ForRecord '以后剪辑短片时，我偏好自然的现场声。'
    & python -B $tool $FolderPath 'undone'
    if($LASTEXITCODE -ne 0){throw 'Undo did not take effect'}
    Write-Output "PASS shipped UI, configured hooks, popup, owner edit, permission and undo. Stop return to review button $script:deliveryMs ms"
}
$results=@()
for($i=0;$i -lt $Runs;$i++){
    $root=Join-Path $checks ('trial-'+[Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $root | Out-Null
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $script:process=Start-Process -FilePath $exe -ArgumentList '--trial' -WindowStyle Hidden -WorkingDirectory $root -PassThru -Environment @{TEMP=$root;TMP=$root;NODE_PATH='';NODE_OPTIONS='';PATH="$env:SystemRoot\System32"}
    try{
        $script:onlyTrial=[System.Windows.Automation.PropertyCondition]::new($element::ProcessIdProperty,[int]$process.Id)
        $null=Wait-ForElement {
            foreach($window in $element::RootElement.FindAll($children,$script:onlyTrial)){
                if(!$window.Current.IsOffscreen -and $window.Current.Name.StartsWith('可可龙')) {return $window}
            }
        } 'first visible client window'
        $visible=$timer.ElapsedMilliseconds
        $null=Get-TrialControl 'compose'
        $startup=$timer.ElapsedMilliseconds
        Write-Output "Cold start to visible window $visible ms, enabled compose button $startup ms"
        $folder=Get-ChildItem -LiteralPath $root -Directory -Filter 'Coclon-*' | Select-Object -First 1
        if($null -eq $folder -or !(Test-Path -LiteralPath (Join-Path $folder.FullName 'Library\library.sqlite'))){throw 'Trial isolation is unavailable'}
        $node=Get-ChildItem -LiteralPath (Join-Path $folder.FullName 'Runtime') -File -Recurse -Filter 'node.exe'
        if(!$node -or (Get-FileHash -LiteralPath $node.FullName).Hash -ne '364DBC8442F8D5C04FD4226BCFCF8E60D3268627EB1D7BE214A91BB7D74CDBB9'){throw 'Bundled runtime mismatch'}
        Invoke-TrialButton 'compose'
        $inputText='我突然意识到，给自己留一点安静很重要。'
        Set-TrialText 'edit-body' $inputText
        Invoke-TrialButton 'commit'
        Invoke-TrialButton 'nav-judgment'
        Wait-ForRecord $inputText
        Set-TrialText 'search' '安静'
        Start-Sleep -Milliseconds 400
        Wait-ForRecord $inputText
        $script:deliveryMs=$null
        $mode='basic'
        if ($NameReminder) {
            $mode='short-name'
            Invoke-TrialHandoff $folder.FullName $mode
        } elseif ($Skills) {
            $mode='skills'
            Invoke-TrialSkill $folder.FullName
        } elseif ($Handoff -and $i -lt 3) {
            $mode=@('handoff','quick','personal')[$i]
            Invoke-TrialHandoff $folder.FullName $mode
        }
        Invoke-TrialButton 'nav-settings'
        Invoke-TrialButton 'quit'
        if(!$process.WaitForExit(9000) -or $process.ExitCode -ne 0){throw 'Unclean exit'}
        if(Test-Path -LiteralPath $folder.FullName){throw 'Temporary profile was not cleaned'}
        Write-Output 'PASS private entry, recall by search, exit and isolated cleanup'
        $row=[ordered]@{run=$i+1;windowMs=$visible;startupMs=$startup;workflowMs=$timer.ElapsedMilliseconds;mode=$mode;result='pass'}
        if($NameReminder){$row.clientStartToReviewMs=$script:deliveryMs}else{$row.stopReturnToReviewMs=$script:deliveryMs}
        $results+=[pscustomobject]$row
    }finally{
        if(!$process.HasExited){
            try {Invoke-TrialButton 'nav-settings';Invoke-TrialButton 'quit'}catch{}
            if(!$process.WaitForExit(2500)){$process.Kill()}
        }
        $process.Dispose()
        if(!(Get-ChildItem -LiteralPath $root -Force)){Remove-Item -LiteralPath $root}
    }
}
$report=[ordered]@{sha256=(Get-FileHash -LiteralPath $exe).Hash;measurements=$results}
$name=if($NameReminder){'release-short.json'}elseif($Skills){'release-skills.json'}else{'release.json'}
[IO.File]::WriteAllText((Join-Path $checks $name),($report | ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))

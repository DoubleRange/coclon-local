using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        DateTime skillCheck=DateTime.UtcNow.AddSeconds(10);
        bool expandSkills;
        async Task CheckForSkills() {
            if(!Settings.Yes("skillDiscovery") || DateTime.UtcNow<skillCheck || popup!=null || !IsEnabled)return;
            skillCheck=DateTime.UtcNow.AddMinutes(1);
            if(page=="skill" && IsVisible && WindowState!=WindowState.Minimized) {
                if(query=="" && !IsKeyboardFocusWithin)await LoadRows(false);
                return;
            }
            var alert=await db.Call("discoverSkills",new{notify=true});
            if(alert.N("count")>0 && !exiting && popup==null && IsEnabled && DesktopAvailable()) {
                alert["localSkills"]=true;
                Notify(alert,false);
            }
        }
        void ShowDiscovered(Map result,bool hasRecords){
            var local=result.Rows("skills");
            if(query!="")local=local.Where(f=>(f.S("name")+" "+f.S("source")).IndexOf(query,StringComparison.OrdinalIgnoreCase)>=0).ToArray();
            var refresh=Go("刷新",()=>LoadRows(false),"muted","RefreshCw");Id(refresh,"refresh-skills");
            var label=local.Length==0?"本机技能":"本机技能  ·  "+local.Length;
            view.Children.Add(Space(Apart(Heading(label,18),refresh),10,0,4));
            if(result.Yes("partial"))view.Children.Add(Hint("部分目录未能检查，可手动选择 SKILL.md。"));
            if(local.Length==0)view.Children.Add(Space(Hint(query!=""?"没有匹配的本机技能。":"没有待导入的技能。"),2,0,12));
            int take=expandSkills?local.Length:4;
            foreach(var entry in local.Take(take)){
                var inspect=Go("查看",()=>ReviewSkill(entry),"outline");
                Id(inspect,"inspect-"+entry.S("id"),"查看 "+entry.S("name"));
                var name=One(entry.S("name"),15,"ink",true);
                name.ToolTip=entry.S("path");
                var source=One(entry.S("source")+(entry.Yes("updated")?"  ·  文件有更新":""),13,"fade");
                view.Children.Add(ListLine(Col(name,source),inspect,9));
            }
            if(local.Length>4) {
                var more=Go(expandSkills?"收起":"查看全部 "+local.Length+" 项",async()=>{
                    expandSkills=!expandSkills;
                    await LoadRows(false);
                    if(!expandSkills)scroll.ScrollToTop();
                },"muted",expandSkills?"ChevronRight":"ChevronDown");
                Id(more,"expand-skills"); view.Children.Add(Space(AtLeft(more),5));
            }
            if(hasRecords)view.Children.Add(Space(Heading("技能库",18),21,0,2));
        }
        async Task ReviewSkill(Map entry) {
            string path=entry.S("path");
            Map material;
            try{material=await Task.Run(()=>ReadMaterial(path,new string[0]));}
            catch(Exception){Say("无法读取这份技能，请刷新后检查原文件。");return;}
            var sheet=new Sheet(this,"导入技能",604,571);
            var main=ReadOnly(material.S("body"),236);
            Id(main,"skill-source","SKILL.md 原文");
            var title=One(material.S("title"),18,"ink",true);
            title.ToolTip=path;
            var refs=Col();
            var attach=Go("选择参考文件",async()=>{
                var choose=new OpenFileDialog{Title="选择参考文件",Filter="Markdown 和纯文本|*.md;*.markdown;*.txt",
                    Multiselect=true,CheckFileExists=true,DereferenceLinks=false,RestoreDirectory=true,InitialDirectory=Path.GetDirectoryName(path)};
                if(choose.ShowDialog(sheet)!=true)return;
                var files=choose.FileNames;
                var next=await Task.Run(()=>ReadMaterial(path,files));
                if(next.S("body")!=material.S("body")){sheet.Fail("原文件有变化，请重新查看后再导入。");return;}
                material=next;refs.Children.Clear();
                refs.Children.Add(Attachments(next.Rows("files"),sheet));
                refs.Children.Add(AtLeft(Tiny("移除参考文件",()=>{material["files"]=new Map[0];refs.Children.Clear();})));
            },"muted","Paperclip");
            var scenes=Input("","可留空",860);
            var tagStatus=Hint("");
            scenes.TextChanged+=delegate{
                tagStatus.Text=String.Join("　",Tags(scenes.Text).Select(s=>(KnownScene(s)?"沿用 · ":"新建 · ")+s));
            };
            var tag=Go("判断场景",async()=>{
                string body=material.S("body");
                if(!(await db.Call("modelAllowed",new{body})).Yes("allowed")){sheet.Fail("正文过长或包含隐私信息，请手动选择场景。");return;}
                var matches=await db.Call("sceneChoices",new{body});
                if(!Confirm(sheet,"将当前 SKILL.md 正文发送给 "+model.Host+" 判断场景。"+Disclosure(matches)+"不发送附件。","判断场景"))return;
                sheet.Busy=true;sheet.Body.IsEnabled=sheet.Footer.IsEnabled=false;
                try{
                    var result=await model.Tag(body,matches.A("names"),System.Threading.CancellationToken.None);
                    var next=await db.Call("modelResult",new{body,result});
                    scenes.Text=next.Join("scenes");
                    if(scenes.Text=="")tagStatus.Text="未建议场景，可直接导入。";
                }finally{sheet.Busy=false;sheet.Body.IsEnabled=sheet.Footer.IsEnabled=true;}
            },"plain","Sparkles");
            if(model==null)tag.Visibility=Visibility.Collapsed;
            sheet.Add(Apart(Heading("导入技能",24),Hint(entry.S("source"))),
                Space(title,20,0,9),main,Space(Apart(AtLeft(attach),Row(Space(IconOf("LockKeyhole",15,"pine"),0,7),One("仅自己",14,"pine"))),10),
                refs,Fold("适用场景",Col(SceneField(scenes,"选择或输入场景"),Apart(tagStatus,tag))),Space(Hint(entry.Yes("updated")?"将保留原记录，更新内容另存为私有副本。":"只保存预览的文本，不执行脚本。"),5));
            sheet.Cancel("取消");
            Map saved=null;
            var confirm=sheet.ActionButton("确认导入",async()=>{
                saved=await db.Call("importSkill",new{id=entry.S("id"),stamp=entry.S("stamp"),confirm=true,
                    title=material.S("title"),body=material.S("body"),files=material.Rows("files"),scenes=Tags(scenes.Text)});
                sheet.Done();
            },"main","Check");
            Id(confirm,"confirm-import");
            sheet.ShowDialog();
            if(!sheet.Committed || saved==null)return;
            await Reload(true);
            Say(saved.Yes("duplicate")?"技能库中已有相同内容，未重复导入":"已导入技能，仅自己可见","查看",()=>OpenRecord(saved.S("id")));
        }
    }
}

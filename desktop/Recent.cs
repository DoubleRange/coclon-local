using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        const string CodexNotice="读取本机 Codex 会话里从现在起新增的输入和最终回复。只在可可龙运行时读取，不回扫历史。\n\n最近一轮在内存中保留 30 分钟。只有你的输入会触发待确认建议。回复只供手动查看和整理。";
        async Task LocalCodex() {
            bool replacing=state.Rows("links").Any(l=>l.S("client")=="codex" && l.Yes("eventsOnly") && !l.Yes("localSession"));
            if(!Confirm(this,CodexNotice+(model!=null && model.DecisionSince>0?"\n\n敏感信息过滤后的新输入（含个人自述）会交给百炼判断。仅入选片段和相关场景名发给 "+model.Host+" 整理。":"")+(replacing?"\n\n同时移除可可龙写入的旧 Codex 提醒命令。":""),"开启本机读取"))return;
            await db.Call("localCodex",new{confirm=true});
            await Reload(true);Say("已开启，下一条新消息会出现在「上一条」");
        }
        static string ModelLabel(LocalModel m){
            return Flat(m.Label==""?m.Model:m.Label,26);
        }
        async Task LastMessage(){
            var message=await db.Call("recent");
            bool has=message.S("id")!="";
            var sheet=new Sheet(this,"上一条",596,has?512:314);
            var title=Heading("上一条",25);
            if(!has){
                bool start=message.Yes("available") && !message.Yes("enabled");
                string note=message.Yes("offline")?"本机会话目录暂时不可用，请检查 Codex 后重新开启。":
                    message.Yes("excluded")?"上一条涉及隐私、过长或要求不记录，已跳过。":
                    start?"开启本机读取后，这里会显示你发给 Codex 的新消息和最终回复。":
                    message.Yes("enabled")?"等待 Codex 的新消息。保持可可龙在托盘运行，发送后再来查看。":
                    "还没有可预览的消息。请在连接与项目中检查接入。";
                sheet.Add(title,Space(Txt(note,15),22),Space(Hint("只暂存最近一轮。清除、退出或超过 30 分钟后不再显示。"),12));
                sheet.Cancel("关闭");
                var action=sheet.ActionButton(start?"开启本机读取":"查看连接",()=>{sheet.Done();return Task.CompletedTask;});
                Id(action,"recent-start");
                sheet.ShowDialog();
                if(sheet.Committed){if(start)await LocalCodex();else await ShowPage("links");}
                return;
            }
            string input=message.S("input"),reply=message.S("reply");
            bool answer=reply!="";
            var mine=Tiny("我发的",null);
            var theirs=Tiny("Agent 回复",null);
            Id(mine,"recent-user");Id(theirs,"recent-agent");
            var box=Input("","只保留想整理的文字",64000,true);
            box.Height=196;box.Padding=new Thickness(12,10,12,10);box.IsUndoEnabled=false;
            Id(box,"recent-body");
            var info=Hint("");
            Action<bool> select=showAnswer=>{
                answer=showAnswer;
                box.Text=answer?reply:input;
                box.ScrollToHome();
                mine.Content=One("我发的",14,answer?"fade":"pine",!answer);
                theirs.Content=One("Agent 回复",14,answer?"pine":"fade",answer);
                info.Text=Flat(message.S("source"),22)+"  ·  "+message.Time(answer?"answerAt":"at");
            };
            mine.Click+=delegate{if(answer){reply=box.Text;select(false);}};
            theirs.Click+=delegate{if(!answer){input=box.Text;select(true);}};
            select(answer);
            var tabs=Row(input==""?null:mine);
            if(reply!="")tabs.Children.Add(Space(theirs,0,0,0,8));
            if(reply==""){
                var timer=new System.Windows.Threading.DispatcherTimer{Interval=TimeSpan.FromSeconds(1)};
                timer.Tick+=async delegate{
                    timer.Stop();
                    if(!sheet.IsVisible)return;
                    try{
                        var next=await db.Call("recent",new{refresh=false});
                        if(!sheet.IsVisible || next.S("id")!=message.S("id"))return;
                        if(next.S("reply")==""){timer.Start();return;}
                        reply=next.S("reply");message=next;
                        tabs.Children.Add(Space(theirs,0,0,0,8));
                    }catch{}
                };
                sheet.Closed+=delegate{timer.Stop();};
                timer.Start();
            }
            var services=new[]{model,secondModel}.Where(s=>s!=null).ToArray();
            var models=Select(services.Select((s,i)=>new Choice(i.ToString(),ModelLabel(s))),"0");
            Id(models,"recent-model");
            models.Width=188;
            var policy=Hint(services.Length>0?"可先删改，发送前核对候选场景。":"可直接编辑，或在设置中添加模型接口。");
            sheet.Add(Apart(title,info),Space(tabs,13),Line(3,12),box,
                Space(services.Length>1?(FrameworkElement)Apart(policy,models):policy,12));
            bool settings=false,cleared=false;
            Map draft=null;
            var clear=sheet.ActionButton("清除",async()=>{
                await db.Call("clearRecent",new{id=message.S("id")});
                cleared=true;sheet.Done();
            },"muted",null,true);
            Id(clear,"clear-recent");
            var direct=sheet.ActionButton("直接编辑",async()=>{
                draft=await db.Call("recentDraft",new{body=box.Text,reply=answer});
                sheet.Done();
            },"outline");
            Id(direct,"recent-edit");
            var organize=sheet.ActionButton(services.Length==0?"设置模型":"用模型整理",async()=>{
                if(services.Length==0){settings=true;sheet.Done();return;}
                var service=services[Math.Max(0,models.SelectedIndex)];
                string text=box.Text.Trim();
                if(!(await db.Call("modelAllowed",new{body=text})).Yes("allowed")){
                    sheet.Fail("请先去掉敏感信息、路径或拒绝记录的内容，并保留 1 至 16000 字。");return;
                }
                var matches=await db.Call("sceneChoices",new{body=text});
                if(!Confirm(sheet,"将上框文字发送给 "+service.Host+" 的 "+service.Model+"。"+Disclosure(matches)+"不带其他消息，可能产生费用。","确认发送给 "+ModelLabel(service)))return;
                string prior=policy.Text;policy.Text="正在整理，请稍候…";
                try{
                    var result=await service.Organize(text,answer,matches.A("names"),CancellationToken.None);
                    draft=await db.Call("recentDraft",new{body=text,reply=answer,result});
                    sheet.Done();
                }finally{policy.Text=prior;}
            },"main","Sparkles");
            Id(organize,"recent-organize");
            sheet.ShowDialog();
            if(cleared)Say("已清除这一轮临时预览");
            else if(settings)await ModelSettings();
            else if(draft!=null)await Edit(draft,null);
        }
    }
}

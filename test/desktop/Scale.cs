using System;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Windows.Threading;
using System.Diagnostics;
using System.Windows;
using System.Threading.Tasks;
using System.Windows.Controls;

namespace Coclon {
    sealed partial class Shell {
        static double Percentile(List<double> values,double p){
            return Math.Round(values.OrderBy(v=>v).ElementAt((int)Math.Ceiling(values.Count*p)-1),2);
        }
        async Task ScaleCheck(){
            var projectRow=await db.Call("project",new{name="千条压力测试"});
            string projectId=projectRow.S("id");
            var timer=Stopwatch.StartNew();
            for(int i=0;i<1000;i++)
                await db.Call("save",new{kind="memory",subtype=i%2==0?"reference":"note",
                    title="资料检索 第 "+i+" 条",body=(i%3==0?"学术研究":"软件开发")+" 参考材料。整理原始素材后检查引用以及所有附录的完整性。"+
                        "对照记录核查关键段落，列出下一步行动。\n"+i,projectId,scope="private",scenes=new[]{i%3==0?"学术研究":"软件开发"}});
            Checks.Log("inserted 1000 via desktop bridge in "+timer.ElapsedMilliseconds+" ms");
            await ShowPage("memory");
            feedback.Visibility=Visibility.Collapsed;
            project=projectId;
            await LoadRows(true);
            await Checks.Shot(this,"scale");
            var list=new List<double>();var filter=new List<double>();
            for(int i=0;i<32;i++){
                query="";
                timer.Restart();
                await LoadRows(true);
                await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                UpdateLayout();
                list.Add(timer.Elapsed.TotalMilliseconds);
                query=i%2==0?"学术研究":"软件开发";
                timer.Restart();
                await LoadRows(true);
                await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                UpdateLayout();
                filter.Add(timer.Elapsed.TotalMilliseconds);
            }
            Checks.Log("rendered n=32 list p95="+Percentile(list,0.95)+" search p95="+Percentile(filter,0.95));
            File.WriteAllText(Path.Combine(Checks.Folder,"render.json"),testJson.Serialize(new{
                records=1000,units="ms",list,filter,listP95=Percentile(list,0.95),filterP95=Percentile(filter,0.95)}));
            category="reference";query="学术研究";scene="学术研究";
            await LoadRows(true);await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);UpdateLayout();
            Checks.Assert(Checks.Tree<TextBlock>(view).Any(t=>t.Text=="资料检索 第 996 条") &&
                !Checks.Tree<TextBlock>(view).Any(t=>t.Text=="资料检索 第 999 条"),"D4 UI filter intersection including project, scene and subtype");
            var next=Checks.Named(view,"下一页");
            Checks.Press(next);
            await Checks.Until(()=>next.IsEnabled,"paging");
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);UpdateLayout();
            Checks.Assert(offset>0 && !Checks.Tree<TextBlock>(view).Any(t=>t.Text=="资料检索 第 996 条"),"D4 pagination");
            Checks.Press(Checks.Named(view,"上一页"));
            await Checks.Until(()=>offset==0,"previous page");
            await ShowPage("settings");
        }
    }
}

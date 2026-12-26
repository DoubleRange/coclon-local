using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    static class Data {
        public static object Value(this Map row,string key) {
            object found;
            return row!=null && row.TryGetValue(key,out found) ? found:null;
        }
        public static string S(this Map row,string key) {return Convert.ToString(row.Value(key),CultureInfo.InvariantCulture)??"";}
        public static Map M(this Map row,string key) {return row.Value(key) as Map;}
        public static bool Yes(this Map row,string key) {return Convert.ToBoolean(row.Value(key));}
        public static long N(this Map row,string key) {return Convert.ToInt64(row.Value(key));}
        public static object[] A(this Map row,string key) {return row.Value(key) as object[] ?? new object[0];}
        public static Map[] Rows(this Map row,string key) {return row.A(key).OfType<Map>().ToArray();}
        public static string Join(this Map row,string key) {return String.Join("、",row.A(key).Select(obj=>Convert.ToString(obj)));}
        public static string Time(this Map row,string key) {
            var ms=row.N(key);
            if(ms<=0)return "";
            var dt=DateTimeOffset.FromUnixTimeMilliseconds(ms).LocalDateTime;
            return dt.Date==DateTime.Today ? "今天 "+dt.ToString("HH:mm") : dt.ToString(dt.Year==DateTime.Today.Year ? "M 月 d 日 HH:mm":"yyyy.MM.dd HH:mm");
        }
    }

    class Choice {
        public string Key;
        public string Name;
        public Choice(string key,string name){Key=key;Name=name;}
        public override string ToString(){return Name;}
    }

    class Surface : Window {
        protected static Brush B(string key) {return (Brush)Application.Current.FindResource(key);}
        protected static FontFamily Font(string key) {return (FontFamily)Application.Current.FindResource(key);}
        protected static readonly string[] Kinds={"judgment","memory","skill"};
        protected static string Kind(string k) {
            return k=="judgment"?"个人与偏好":k=="memory"?"知识库":k=="skill"?"技能":k=="archived"?"已归档":k=="settings"?"设置":k=="links"?"连接与项目":"待确认";
        }
        protected static string Scope(string k) {return k=="agents"?"已授权 Agent":k=="scene"?"指定场景":k=="project"?"仅本项目":"仅自己";}
        protected static string Status(string k){return k=="active"?"已保存":k=="archived"?"已归档":"待确认";}
        static readonly Map icons=(Map)new JavaScriptSerializer().DeserializeObject(Bundle.Text("icons"));
        static BitmapSource brand;
        static double D(Map bag,string name){return Convert.ToDouble(bag.Value(name),CultureInfo.InvariantCulture);}
        public Surface() {
            Background=B("paper"); Foreground=B("ink");FontFamily=Font("ui");FontSize=14;
            UseLayoutRounding=true;
            TextOptions.SetTextFormattingMode(this,TextFormattingMode.Display);
            TextOptions.SetTextRenderingMode(this,TextRenderingMode.Auto);
            if(brand==null) {
                using(var input=Bundle.Resource("logo")) {
                    var frames=new IconBitmapDecoder(input,BitmapCreateOptions.PreservePixelFormat,BitmapCacheOption.OnLoad);
                    brand=frames.Frames.OrderByDescending(f=>f.PixelWidth).First();
                    brand.Freeze();
                }
            }
            Icon=brand;
        }
        protected static Image Logo(double size) {
            var image=new Image{Width=size,Height=size,Source=brand};
            RenderOptions.SetBitmapScalingMode(image,BitmapScalingMode.HighQuality);
            return image;
        }
        protected static FrameworkElement IconOf(string name,double size=18,string color="fade") {
            var surface=new Canvas{Width=24,Height=24};
            foreach(object[] spec in icons.A(name)) {
                var kind=spec[0].ToString();
                var m=(Map)spec[1];
                Geometry geo=null;
                if(kind=="path")geo=Geometry.Parse(m.S("d"));
                if(kind=="polyline")geo=Geometry.Parse("M"+m.S("points"));
                if(kind=="rect")geo=new RectangleGeometry(new Rect(D(m,"x"),D(m,"y"),D(m,"width"),D(m,"height")),D(m,"rx"),D(m,"rx"));
                if(kind=="circle"||kind=="ellipse")geo=new EllipseGeometry(new Point(D(m,"cx"),D(m,"cy")),D(m,kind=="circle"?"r":"rx"),D(m,kind=="circle"?"r":"ry"));
                if(kind=="line")geo=new LineGeometry(new Point(D(m,"x1"),D(m,"y1")),new Point(D(m,"x2"),D(m,"y2")));
                if(geo==null)continue;
                geo.Freeze();
                surface.Children.Add(new Path{Data=geo,Stroke=B(color),StrokeThickness=1.75,StrokeStartLineCap=PenLineCap.Round,StrokeEndLineCap=PenLineCap.Round,StrokeLineJoin=PenLineJoin.Round});
            }
            return new Viewbox{Width=size,Height=size,Child=surface,VerticalAlignment=VerticalAlignment.Center};
        }
        protected static void Id(FrameworkElement control,string id,string name=null) {
            AutomationProperties.SetAutomationId(control,id);
            if(name!=null)AutomationProperties.SetName(control,name);
        }
        protected static T Space<T>(T node,double top=0,double right=0,double bottom=0,double left=0) where T:FrameworkElement {
            node.Margin=new Thickness(left,top,right,bottom);return node;
        }
        protected static T AtLeft<T>(T node) where T:FrameworkElement {node.HorizontalAlignment=HorizontalAlignment.Left;return node;}
        protected static T Right<T>(T node) where T:FrameworkElement {node.HorizontalAlignment=HorizontalAlignment.Right;return node;}
        protected static TextBlock Txt(string text,double size=14,string color="ink",bool bold=false) {
            return new TextBlock{Text=text,FontSize=size,FontWeight=bold?FontWeights.SemiBold:FontWeights.Normal,Foreground=B(color),VerticalAlignment=VerticalAlignment.Center,LineHeight=Math.Round(size*1.65)};
        }
        protected static TextBlock Heading(string s,double size=23) {
            var t=Txt(s,size,"ink",true);t.FontFamily=Font("book");return t;
        }
        protected static TextBlock One(string text,double size=14,string color="ink",bool bold=false){
            var t=Txt(text,size,color,bold);t.TextWrapping=TextWrapping.NoWrap;t.TextTrimming=TextTrimming.CharacterEllipsis;return t;
        }
        protected static TextBlock Hint(string s) {return Txt(s,13,"fade");}
        protected static Border Line(double top=16,double bottom=16){
            return Space(new Border{Height=1,Background=B("line")},top,0,bottom);
        }
        protected static StackPanel Row(params UIElement[] children) {
            var p=new StackPanel{Orientation=Orientation.Horizontal,VerticalAlignment=VerticalAlignment.Center};
            foreach(var child in children)if(child!=null)p.Children.Add(child);
            return p;
        }
        protected static StackPanel Col(params UIElement[] children) {
            var p=new StackPanel();
            foreach(var child in children)if(child!=null)p.Children.Add(child);
            return p;
        }
        protected static DockPanel Apart(UIElement left,FrameworkElement right) {
            var p=new DockPanel();
            DockPanel.SetDock(right,Dock.Right);p.Children.Add(right);p.Children.Add(left);return p;
        }
        protected static Grid Pair(UIElement a,UIElement b,double first=1,double last=1) {
            var grid=new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(first,GridUnitType.Star)});
            grid.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(15)});
            grid.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(last,GridUnitType.Star)});
            grid.Children.Add(a);Grid.SetColumn(b,2);grid.Children.Add(b);
            return grid;
        }
        protected static Border Box(UIElement body,string fill="soft",int pad=16,int radius=10,string edge="none") {
            return new Border{Background=B(fill),BorderBrush=B(edge),BorderThickness=new Thickness(edge=="none"?0:1),CornerRadius=new CornerRadius(radius),Padding=new Thickness(pad),Child=body};
        }
        protected static Button Btn(string label,Action run,string style="plain",string icon=null) {
            var fg=style=="main"||style=="dark"?"white":style=="danger"?"warm":style=="accent"?"pine":style=="muted"?"fade":"ink";
            var bg=style=="main"?"pine":style=="dark"?"ink":style=="accent"?"leaf":style=="danger"?"warmSoft":"none";
            var b=new Button{Background=B(bg),Foreground=B(fg),BorderBrush=B(style=="outline"?"edge":"none")};
            var text=label==""?null:One(label,13.5,fg,style=="main"||style=="dark");
            if(icon=="ChevronRight" && text!=null)b.Content=Row(text,Space(IconOf(icon,16,fg),0,0,0,6));
            else b.Content=Row(icon==null ? null:Space(IconOf(icon,16,fg),0,label==""?0:7),text);
            if(run!=null)b.Click+=delegate{run();};
            if(label!="")AutomationProperties.SetName(b,label);
            return b;
        }
        protected static Button Tiny(string label,Action run,string icon=null,string style="muted") {
            var b=Btn(label,run,style,icon);b.Padding=new Thickness(7,4,7,4);b.MinHeight=30;return b;
        }
        protected static Button Go(string label,Func<Task> run,string style="main",string icon=null) {
            var b=Btn(label,null,style,icon);
            b.Click+=async delegate {
                if(!b.IsEnabled)return;
                b.IsEnabled=false;
                try { await run(); } catch(Exception ex) {
#if CHECK
                    Checks.Fail(ex);
#else
                    Warn(Entry.FailText(ex),Window.GetWindow(b));
#endif
                }
                finally {b.IsEnabled=true;}
            };
            return b;
        }
        // Preview handles editable fields before the built-in text editor
        // interprets Enter. Expose the same command to keyboard bindings.
        protected static void Shortcut(Window target,Key key,Action invoke) {
            var command=new RoutedCommand("Coclon"+key.ToString(),typeof(Surface));
            target.CommandBindings.Add(new CommandBinding(command,delegate(object s,ExecutedRoutedEventArgs e){
                e.Handled=true;invoke();
            }));
            target.InputBindings.Add(new KeyBinding(command,key,ModifierKeys.Control){CommandTarget=target});
            target.PreviewKeyDown+=delegate(object s,KeyEventArgs e){
                if(e.Key==key && Keyboard.Modifiers==ModifierKeys.Control){
                    e.Handled=true;
                    if(!e.IsRepeat && command.CanExecute(null,target))command.Execute(null,target);
                }
            };
        }
        protected static void Warn(string message,Window window=null) {
            if(window!=null && window.IsVisible)MessageBox.Show(window,message,"可可龙",MessageBoxButton.OK,MessageBoxImage.Warning);
            else MessageBox.Show(message,"可可龙",MessageBoxButton.OK,MessageBoxImage.Warning);
        }
        protected static bool Confirm(Window owner,string message,string caption="请确认") {
            return MessageBox.Show(owner,message,caption,MessageBoxButton.OKCancel,MessageBoxImage.Question,MessageBoxResult.Cancel)==MessageBoxResult.OK;
        }
        protected static TextBox Input(string value,string hint="",int max=300,bool multiline=false) {
            var t=new TextBox{Text=value??"",MaxLength=max,Tag=hint,AcceptsReturn=multiline,TextWrapping=multiline?TextWrapping.Wrap:TextWrapping.NoWrap,
                VerticalContentAlignment=multiline?VerticalAlignment.Top:VerticalAlignment.Center,VerticalScrollBarVisibility=multiline?ScrollBarVisibility.Auto:ScrollBarVisibility.Hidden};
            if(multiline){t.Height=130; TextBlock.SetLineHeight(t,23);}
            if(hint!="")AutomationProperties.SetName(t,hint);return t;
        }
        protected static FrameworkElement Field(string name,FrameworkElement control) {
            AutomationProperties.SetName(control,name);
            return Space(Col(Space(Txt(name,13,"fade"),0,0,5),control),12);
        }
        protected static ComboBox Select(IEnumerable<Choice> entries,string key="") {
            var c=new ComboBox{HorizontalAlignment=HorizontalAlignment.Stretch,VerticalContentAlignment=VerticalAlignment.Center};
            foreach(var e in entries)c.Items.Add(e);
            c.SelectedIndex=Math.Max(0,c.Items.Cast<Choice>().ToList().FindIndex(v=>v.Key==key));
            return c;
        }
        protected static string KeyOf(ComboBox c) {var chosen=c.SelectedItem as Choice;return chosen==null?"":chosen.Key;}
        protected static ScrollViewer Scroll(UIElement content) {
            return new ScrollViewer{Content=content,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled,Focusable=false};
        }
        protected static string[] Tags(string value) {
            return value.Split(new[]{'，',',','、',';','；','|','\n'},StringSplitOptions.RemoveEmptyEntries).Select(v=>v.Trim()).Where(v=>v!="").Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        }
        protected static string Excerpt(string s,int length) {
            if(s.Length<=length)return s;
            return s.Substring(0,Char.IsHighSurrogate(s[length-1])?length-1:length);
        }
        protected static string Flat(string value,int length) {
            string s=(value??"").Trim().Replace('\n',' ').Replace('\r',' ');
            if(s.Length<=length)return s;
            return s.Substring(0,Char.IsHighSurrogate(s[length-1]) ? length-1:length)+"…";
        }
        protected static void ExcludeFromHistory(IDataObject data) {
            foreach(string name in new[]{"ExcludeClipboardContentFromMonitorProcessing","CanIncludeInClipboardHistory","CanUploadToCloudClipboard"})
                data.SetData(name,new System.IO.MemoryStream(new byte[4]),false);
        }
        protected static void Copy(string value) {
            try {
                var data=new DataObject();
                data.SetText(value,TextDataFormat.UnicodeText);
                ExcludeFromHistory(data);
                Clipboard.SetDataObject(data,true);
            }
            catch (System.Runtime.InteropServices.COMException) { throw new InvalidOperationException("暂时无法复制，请手动选择内容。"); }
        }
    }

    class Sheet:Surface {
        public readonly StackPanel Body=Col();
        public readonly StackPanel Footer=Right(Row());
        public readonly StackPanel Leading=AtLeft(Row());
        public readonly TextBlock Error=Txt("",13,"warm");
        public readonly ScrollViewer Viewer;
        public bool Busy;
        public bool Committed;
        public Sheet(Window owner,string title,double width=590,double height=620) {
            Title=title;Owner=owner;ShowInTaskbar=!owner.IsVisible;
            WindowStartupLocation=owner.IsVisible?WindowStartupLocation.CenterOwner:WindowStartupLocation.CenterScreen;
#if CHECK
            WindowStartupLocation=WindowStartupLocation.Manual; Left=-2500;Top=16;ShowActivated=false;ShowInTaskbar=false;
#endif
            Width=Math.Min(width,SystemParameters.WorkArea.Width-30);Height=Math.Min(height,SystemParameters.WorkArea.Height-36);
            MinWidth=Math.Min(440,Width);MinHeight=Math.Min(280,Height);
            var root=new DockPanel();
            var bottom=Col(Space(Error,0,0,10),Line(0,13),Apart(Leading,Footer));
            bottom.Margin=new Thickness(26,4,26,19);
            Error.Visibility=Visibility.Collapsed;
            DockPanel.SetDock(bottom,Dock.Bottom);root.Children.Add(bottom);
            Viewer=Scroll(Space(Body,20,26,8,26)); root.Children.Add(Viewer);
            Content=root;
            PreviewKeyDown+=delegate(object sender,KeyEventArgs e){
                if(e.Key==Key.Escape && !Busy){e.Handled=true;Close();}
            };
            Closing+=delegate(object s,System.ComponentModel.CancelEventArgs e) {if(Busy)e.Cancel=true;};
        }
        public void Add(params UIElement[] nodes){foreach(var n in nodes)if(n!=null)Body.Children.Add(n);}
        public void Fail(string reason){Error.Text=reason;Error.Visibility=Visibility.Visible;}
        public void Done(){Committed=true;Busy=false;Close();}
        public Button ActionButton(string label,Func<Task> action,string style="main",string icon=null,bool leading=false) {
            var b=Btn(label,null,style,icon);
            b.Click+=async delegate {
                if(Busy)return;
                Busy=true;Footer.IsEnabled=Leading.IsEnabled=false;Body.IsEnabled=false;Error.Visibility=Visibility.Collapsed;
                try { await action(); }catch(Exception ex){Fail(Entry.FailText(ex));}
                finally {Busy=false;Body.IsEnabled=true;Footer.IsEnabled=Leading.IsEnabled=true;}
            };
            if(leading)Leading.Children.Add(b);
            else Footer.Children.Add(Space(b,0,0,0,8));
            return b;
        }
        public void Cancel(string text="取消"){Footer.Children.Add(Btn(text,Close,"outline"));}
    }
}

using System;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Linq;
using System.Reflection;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using System.Web.Script.Serialization;
using Map = System.Collections.Generic.Dictionary<string,object>;

[assembly: AssemblyTitle("可可龙")]
[assembly: AssemblyProduct("COCLON Local")]
[assembly: AssemblyDescription("本机个人资料与技能管理")]
[assembly: AssemblyVersion("1.11.0.0")]
[assembly: AssemblyFileVersion("1.11.0.0")]
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8",FrameworkDisplayName=".NET Framework 4.8")]

namespace Coclon {
    static class Bundle {
        public static string Home, Runtime, Node;
        public static bool Isolated;
        public static Stream Resource(string name) {
            var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
            if (stream==null) throw new InvalidDataException("缺少内置文件");
            return stream;
        }
        public static string Text(string name) {
            using (var sr=new StreamReader(Resource(name),Encoding.UTF8)) return sr.ReadToEnd();
        }
        static string Hex(byte[] bytes) {return BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant();}
        static string Hash(string path) {
            using(var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read,131072,FileOptions.SequentialScan))
            using(var sha=new SHA256Cng())return Hex(sha.ComputeHash(file));
        }
        static string Inside(string root,string name) {
            string path=Path.GetFullPath(Path.Combine(root,name));
            if(!path.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
            return path;
        }
        public static void Prepare() {
#if CHECK
            Checks.Log("preparing runtime");
#endif
            string root = Isolated ? Path.Combine(Path.GetTempPath(),"Coclon-"+Guid.NewGuid().ToString("N")) :
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"COCLON Local");
            Home=Path.Combine(root,"Library");
            Directory.CreateDirectory(Home);
#if DEV
            Runtime=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,@"..\.."));
            Node=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"nodejs\node.exe");
#else
            string manifest=Text("manifest").Trim();
            using (var sha=SHA256.Create()) Runtime=Path.Combine(root,"Runtime",Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(manifest))).Substring(0,20));
            var files=new Dictionary<string,string>();
            foreach(var line in manifest.Split('\n')) files.Add(line.Substring(65).Trim(),line.Substring(0,64));
            if(!Directory.Exists(Runtime)) {
                string staging=Runtime+".partial-"+Guid.NewGuid().ToString("N");
                Directory.CreateDirectory(staging);
                try {
                    using(var zip=new ZipArchive(Resource("payload"),ZipArchiveMode.Read)) {
                        foreach(var entry in zip.Entries) {
                            if(!files.ContainsKey(entry.FullName)) throw new InvalidDataException();
                            var path=Inside(staging,entry.FullName);
                            Directory.CreateDirectory(Path.GetDirectoryName(path));
                            using(var from=entry.Open())using(var to=new FileStream(path,FileMode.CreateNew)) from.CopyTo(to);
                        }
                    }
                    Directory.Move(staging,Runtime);
#if CHECK
                    Checks.Log("extracted runtime");
#endif
                } finally {
                    if(Directory.Exists(staging)) Directory.Delete(staging,true);
                }
            }
            foreach(var file in files) {
                var path=Inside(Runtime,file.Key);
                if(!File.Exists(path) || Hash(path)!=file.Value) throw new InvalidDataException("运行文件校验失败，请关闭应用后将 Runtime 版本目录改名，再重新启动。");
            }
            Node=Path.Combine(Runtime,"node.exe");
#if CHECK
            Checks.Log("verified runtime");
#endif
#endif
        }
        public static void CleanTrial() {
            if (!Isolated || String.IsNullOrWhiteSpace(Home))return;
            var root=Path.GetDirectoryName(Home);
            if(root.StartsWith(Path.Combine(Path.GetTempPath(),"Coclon-"),StringComparison.OrdinalIgnoreCase) && Directory.Exists(root)) {
                try { Directory.Delete(root,true); } catch(IOException){} catch(UnauthorizedAccessException){}
            }
        }
    }

    // One owner process, private redirected pipes. Requests are ordered;
    // mutations with an unknown outcome are never retried automatically.
    sealed class Bridge : IDisposable {
        Process child;
        int generation;
        public int Generation { get{return Volatile.Read(ref generation);} }
        readonly SemaphoreSlim gate=new SemaphoreSlim(1,1);
        readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=64*1024*1024,RecursionLimit=64};
        bool disposed;
        public void Start() {
            var info=new ProcessStartInfo{
                FileName=Bundle.Node,WorkingDirectory=Bundle.Runtime,
                Arguments="--disable-warning=ExperimentalWarning \"" + Path.Combine(Bundle.Runtime,"bin","desktop.mjs") + "\" \"" + Bundle.Home + "\"",
                CreateNoWindow=true,UseShellExecute=false,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
                StandardOutputEncoding=new UTF8Encoding(false),StandardErrorEncoding=new UTF8Encoding(false)
            };
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            info.EnvironmentVariables.Remove("NODE_V8_COVERAGE");
            info.EnvironmentVariables["COCLON_ISOLATED"]=Bundle.Isolated?"1":"0";
            child = Process.Start(info);
            child.ErrorDataReceived+=(sender,e)=>{};
            child.BeginErrorReadLine();
            Interlocked.Increment(ref generation);
        }
        public async Task<Map> Call(string op, object args=null) {
            await gate.WaitAsync().ConfigureAwait(false);
            try {
                if(disposed) throw new InvalidOperationException("服务正在退出");
                return await Task.Run(async delegate {
                    if(child==null || child.HasExited) {
                        if(child!=null) child.Dispose();
                        Start();
                    }
                    byte[] request=Encoding.UTF8.GetBytes(json.Serialize(new{op,args})+"\n");
                    try {
                        var stream=child.StandardInput.BaseStream;
                        await stream.WriteAsync(request,0,request.Length);
                        await stream.FlushAsync();
                        var reading=child.StandardOutput.ReadLineAsync();
                        if(await Task.WhenAny(reading,Task.Delay(60000))!=reading) {
                            if(!child.HasExited) child.Kill();
                            throw new InvalidOperationException("处理时间过长。请刷新核对保存状态。");
                        }
                        var line=await reading;
                        if(line==null) throw new EndOfStreamException();
                        var data=(Map)json.DeserializeObject(line);
                        if(!(bool)data["ok"]) throw new InvalidOperationException((string)data["error"]);
                        var value=data["value"];
                        return value as Map ?? new Map{{"result",value}};
                    } catch(IOException) {
                        if(!child.HasExited) child.Kill();
                        throw new InvalidOperationException("本机服务连接中断。请刷新核对内容，或重新打开应用。");
                    }
                }).ConfigureAwait(false);
            } finally { gate.Release(); }
        }
        public void Dispose() {
            disposed=true;
            if(child==null)return;
            try {
                if(!child.HasExited) {
                    child.StandardInput.Close();
                    if(!child.WaitForExit(4000)) child.Kill();
                }
            } catch(InvalidOperationException){} catch(IOException){}
            child.Dispose();
        }
    }

    static class Entry {
        static Mutex mutex;
        static EventWaitHandle wake;
        static RegisteredWaitHandle listener;
        static bool locked;
        public static string FailText(Exception e) {
            if(e is InvalidOperationException || e is InvalidDataException) return e.Message;
            if(e is UnauthorizedAccessException) return "无法访问本机文件，请检查文件夹权限。";
            if(e is IOException) return "文件正在使用或磁盘空间不足，请核对文件后重试。";
            return "操作未完成，请重新打开应用后核对资料。";
        }
        [STAThread]
        public static int Main(string[] args) {
            Bundle.Isolated=args.Contains("--trial");
#if CHECK
            Bundle.Isolated=true;
#endif
            var app=new Application {ShutdownMode=ShutdownMode.OnExplicitShutdown};
            Bridge bridge=null;
            Task<Map> prepare=null;
            try {
                if(!Bundle.Isolated) {
                    string id=@"Local\CoclonLocal_1_"+System.Security.Principal.WindowsIdentity.GetCurrent().User.Value;
                    mutex=new Mutex(true,id,out locked);
                    wake=new EventWaitHandle(false,EventResetMode.AutoReset,id+"_focus");
                    if(!locked) {wake.Set(); return 0;}
                }
                bridge=new Bridge();
                // Warm up the bridge and deserialize the first snapshot while WPF
                // creates the shell. The compose action remains disabled until
                // the owner modes and first page are ready.
                prepare=Task.Run(async ()=>{
                    Bundle.Prepare();bridge.Start();
                    return await bridge.Call("state").ConfigureAwait(false);
                });
                using(var stream=Bundle.Resource("theme")) app.Resources=(ResourceDictionary)System.Windows.Markup.XamlReader.Load(stream);
                app.DispatcherUnhandledException+=delegate(object sender,DispatcherUnhandledExceptionEventArgs e) {
#if CHECK
                    e.Handled=true;
                    Checks.Fail(e.Exception);
#else
                    e.Handled=true;
                    MessageBox.Show(FailText(e.Exception),"可可龙",MessageBoxButton.OK,MessageBoxImage.Warning);
#endif
                };
                var shell=new Shell(bridge);
                app.MainWindow=shell;
                if(wake!=null) listener=ThreadPool.RegisterWaitForSingleObject(wake,delegate(object o,bool timedOut){
                    app.Dispatcher.BeginInvoke(new Action(shell.BringBack));
                },null,-1,false);
                app.Startup+=async delegate {
                    try {
#if CHECK
                        shell.WindowStartupLocation=WindowStartupLocation.Manual;
                        shell.Left=-2260;shell.Top=20;shell.ShowInTaskbar=false;shell.ShowActivated=false;
                        shell.Show();
                        await Checks.Shot(shell,"33-loading");
#else
                        shell.BringBack();
#endif
                        await shell.Start(await prepare);
#if CHECK
                        await Checks.Run(shell,bridge,args);
#endif
                    } catch(Exception ex) {
#if CHECK
                        Checks.Fail(ex);
#else
                        MessageBox.Show(FailText(ex),"可可龙启动失败",MessageBoxButton.OK,MessageBoxImage.Warning);
                        app.Shutdown(2);
#endif
                    }
                };
                app.Exit+=delegate { shell.Stop(); };
                return app.Run();
            } catch(Exception ex) {
#if CHECK
                Checks.Fail(ex);
#else
                MessageBox.Show(FailText(ex),"可可龙启动失败",MessageBoxButton.OK,MessageBoxImage.Warning);
#endif
                return 2;
            } finally {
                if(listener!=null) listener.Unregister(null);
                if(prepare!=null && !prepare.IsCompleted)try{prepare.Wait();}catch(AggregateException){}
                if(bridge!=null) bridge.Dispose();
                if(wake!=null) wake.Dispose();
                if(locked)mutex.ReleaseMutex();
                if(mutex!=null)mutex.Dispose();
                Bundle.CleanTrial();
            }
        }
    }
}

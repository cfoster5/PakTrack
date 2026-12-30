using System;
using System.Runtime.InteropServices;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32;

class PakTrack {
    const string DefaultSteam = @"C:\Program Files (x86)\Steam";
    const string Tail = @"ReadyOrNot\Content\Paks";
    static string GetPath(string key, string name) {
        try { return Registry.GetValue(key,name,null) as string; }
        catch { return null; }
    }

    static IEnumerable<string> Libraries() {
        foreach (var steam in new [] {DefaultSteam,
            GetPath(@"HKEY_CURRENT_USER\Software\Valve\Steam","SteamPath"),
            GetPath(@"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Valve\Steam","InstallPath"),
            GetPath(@"HKEY_LOCAL_MACHINE\SOFTWARE\Valve\Steam","InstallPath")}) {
            if (String.IsNullOrEmpty(steam)) continue;
            yield return steam;
            foreach (string folder in new [] {"steamapps","config"}) {
                string text;
                try { text=File.ReadAllText(Path.Combine(steam,folder,"libraryfolders.vdf")); }
                catch { continue; }
                foreach (Match m in Regex.Matches(text,@"""(?:path|[0-9]+)""\s*""([A-Za-z]:[^""]+)""",RegexOptions.IgnoreCase))
                    yield return m.Groups[1].Value.Replace(@"\\",@"\");
            }
        }
        foreach (DriveInfo drive in DriveInfo.GetDrives()) {
            if (drive.DriveType!=DriveType.Fixed || !drive.IsReady) continue;
            foreach (var sub in new [] {"SteamLibrary","Steam",@"Games\Steam",@"Games\SteamLibrary",@"Program Files (x86)\Steam",@"Program Files\Steam",""})
                yield return Path.Combine(drive.Name,sub);
        }
    }

    static IEnumerable<string> Candidates(IEnumerable<string> libraries) {
        var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var lib in libraries) {
            if (!seen.Add(lib)) continue;
            var apps=Path.Combine(lib,"steamapps");
            yield return Path.Combine(apps,"common","Ready Or Not",Tail);
            string manifest;
            try { manifest=File.ReadAllText(Path.Combine(apps,"appmanifest_1144200.acf")); }
            catch { continue; }
            var match=Regex.Match(manifest,@"""installdir""\s*""([^""/:\\]+)""", RegexOptions.IgnoreCase);
            if (match.Success && !match.Groups[1].Value.StartsWith("."))
                yield return Path.Combine(apps,"common",match.Groups[1].Value,Tail);
        }
    }

    // Only the launcher assigns tokens. A browser request never supplies a path.
    class Entry {
        public string Path;
        public long Size, Modified, Created;
    }
    static readonly Dictionary<string,Entry> removable=new Dictionary<string,Entry>();

    static bool IsMod(FileInfo file) {
        if (!file.Exists || !Regex.IsMatch(file.Name,@"\.pak(\.disabled)?$",RegexOptions.IgnoreCase)) return false;
        if (Regex.IsMatch(file.Name,@"^pakchunk\d+-Windows(?:[^a-z0-9]|$)",RegexOptions.IgnoreCase)) return false;
        if (File.Exists(Regex.Replace(file.FullName,@"\.pak(\.disabled)?$",".sig",RegexOptions.IgnoreCase))) return false;
        if ((file.Attributes & (FileAttributes.ReparsePoint|FileAttributes.System|FileAttributes.ReadOnly))!=0) return false;
        for (var d=file.Directory;d!=null;d=d.Parent)
            if ((d.Attributes & FileAttributes.ReparsePoint)!=0) return false;
        return new DriveInfo(file.Directory.Root.FullName).DriveType==DriveType.Fixed;
    }

    static string Register(FileInfo file) {
        if (!IsMod(file)) return null;
        string token=Guid.NewGuid().ToString("N");
        removable[token]=new Entry {Path=file.FullName,Size=file.Length,
            Modified=file.LastWriteTimeUtc.Ticks,Created=file.CreationTimeUtc.Ticks};
        return token;
    }

    // IFileOperation methods must follow the Windows Shell vtable order.
    [ComImport, Guid("947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileOperation {
        void Advise(); void Unadvise();
        void SetOperationFlags(uint flags);
        void SetProgressMessage(); void SetProgressDialog(); void SetProperties(); void SetOwnerWindow();
        void ApplyPropertiesToItem(); void ApplyPropertiesToItems(); void RenameItem(); void RenameItems();
        void MoveItem(); void MoveItems(); void CopyItem(); void CopyItems();
        void DeleteItem(IntPtr item,IntPtr sink);
        void DeleteItems(); void NewItem();
        void PerformOperations();
        void GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
    }

    [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,PreserveSig=false)]
    static extern void SHCreateItemFromParsingName(string path,IntPtr context,ref Guid iid,out IntPtr item);

    static int Recycle(string token) {
        Entry entry;
        if (String.IsNullOrEmpty(token) || !removable.TryGetValue(token,out entry)) return 409;
        removable.Remove(token);
        var file=new FileInfo(entry.Path);
        if (!IsMod(file) || file.Length!=entry.Size || file.LastWriteTimeUtc.Ticks!=entry.Modified ||
            file.CreationTimeUtc.Ticks!=entry.Created) return 409;
        var iid=new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
        var op=(IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("3AD05575-8857-4850-9277-11B85BDB8E09")));
        IntPtr item=IntPtr.Zero;
        try {
            SHCreateItemFromParsingName(entry.Path,IntPtr.Zero,ref iid,out item);
            // FOFX_RECYCLEONDELETE, FOF_NO_CONNECTED_ELEMENTS, FOF_NOERRORUI, FOF_SILENT.
            // Never auto-confirm a permanent deletion or fall back to File.Delete.
            op.SetOperationFlags(0x00080000 | 0x2000 | 0x400 | 4);
            op.DeleteItem(item,IntPtr.Zero);
            op.PerformOperations();
            bool aborted;
            op.GetAnyOperationsAborted(out aborted);
            return aborted || File.Exists(entry.Path) ? 409 : 204;
        } finally {
            if(item!=IntPtr.Zero) Marshal.Release(item);
            Marshal.FinalReleaseComObject(op);
        }
    }

    static void Collect(DirectoryInfo dir,string prefix,List<object> list,ref int skipped) {
        FileInfo[] files;
        try { files=dir.GetFiles(); }
        catch (IOException) { skipped++; return; }
        catch (UnauthorizedAccessException) { skipped++; return; }
        foreach(var file in files) {
            if (!Regex.IsMatch(file.Name,@"\.(pak(\.disabled)?|sig)$",RegexOptions.IgnoreCase)) continue;
            try {
                string recycleToken=null;
                try { recycleToken=Register(file); } catch (IOException) {} catch (UnauthorizedAccessException) {}
                list.Add(new {recycleToken,f=prefix+file.Name,name=file.Name,size=file.Length,lastModified=new DateTimeOffset(file.LastWriteTimeUtc).ToUnixTimeMilliseconds()});
            } catch (IOException) { skipped++; } catch (UnauthorizedAccessException) { skipped++; }
        }
        DirectoryInfo[] subs;
        try { subs=dir.GetDirectories(); }
        catch (IOException) { skipped++; return; }
        catch (UnauthorizedAccessException) { skipped++; return; }
        foreach(var sub in subs) {
            try {
                if ((sub.Attributes & FileAttributes.ReparsePoint)==0) Collect(sub,prefix+sub.Name+"/",list,ref skipped);
            } catch (IOException) { skipped++; } catch (UnauthorizedAccessException) { skipped++; }
        }
    }

    static string Scan(IEnumerable<string> libraries) {
        removable.Clear();
        foreach (var root in Candidates(libraries)) {
            try {
                if (!Directory.Exists(root)) continue;
                var files=new List<object>();
                int skipped=0;
                Collect(new DirectoryInfo(root),"",files,ref skipped);
                if (files.Count==0 && skipped==0) continue;
                return new JavaScriptSerializer().Serialize(new {root,files,skipped});
            } catch (IOException) {} catch (UnauthorizedAccessException) {}
        }
        return "null";
    }

    [STAThread]
    static void Main(string[] args) {
        if (args.Length>0 && args[0]=="--scan") {
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
            Console.Write(Scan(args.Length>1 ? new[]{args[1]} : Libraries()));
            return;
        }
        try { Serve(args.Length>0 && args[0]=="--test",args.Length>1 ? args[1] : null); }
        catch(Exception e) { if(args.Length>0) throw; System.Windows.Forms.MessageBox.Show(e.Message,"PakTrack"); }
    }

    static void Serve(bool test,string testLibrary) {
        var probe=new TcpListener(IPAddress.Loopback,0);
        probe.Start();
        string origin="http://127.0.0.1:"+((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        string route="/"+Guid.NewGuid().ToString("N")+"/";
        using(var listener=new HttpListener()) {
            listener.Prefixes.Add(origin+"/");
            listener.Start();
            if(test) Console.WriteLine(origin+route);
            else Process.Start(new ProcessStartInfo(origin+route){UseShellExecute=true});
            while(true) {
                var task=listener.GetContextAsync();
                if(!task.Wait(TimeSpan.FromMinutes(10))) return;
                var context=task.Result;
                using(var response=context.Response) {
                    try {
                        var request=context.Request;
                        response.Headers["Cache-Control"]="no-store";
                        response.Headers["Referrer-Policy"]="no-referrer";
                        response.Headers["X-Frame-Options"]="DENY";
                        if(request.Url.Authority!=origin.Substring(7)) {response.StatusCode=403;continue;}
                        if(request.RawUrl==route+"recycle") {
                            if(request.HttpMethod!="POST" || request.Headers["Origin"]!=origin) {
                                response.StatusCode=403;continue;
                            }
                            try { response.StatusCode=Recycle(request.Headers["X-PakTrack-File"]); }
                            catch(Exception) {response.StatusCode=500;}
                            continue;
                        }
                        if(request.HttpMethod!="GET") {response.StatusCode=405;continue;}
                        if(request.RawUrl==route) {
                            response.ContentType="text/html; charset=utf-8";
                            using(var s=typeof(PakTrack).Assembly.GetManifestResourceStream("PakTrack.html")) s.CopyTo(response.OutputStream);
                        } else if(request.RawUrl==route+"detect") {
                            response.ContentType="application/json";
                            var bytes=Encoding.UTF8.GetBytes(Scan(test && testLibrary!=null ? new[]{testLibrary} : Libraries()));
                            response.OutputStream.Write(bytes,0,bytes.Length);
                        } else if(request.RawUrl==route+"alive") response.StatusCode=204;
                        else response.StatusCode=404;
                    } catch(HttpListenerException) {} catch(IOException) {}
                }
            }
        }
    }
}

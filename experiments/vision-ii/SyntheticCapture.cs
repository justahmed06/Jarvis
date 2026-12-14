// Test fixture only. No desktop picker, file output, network or general window selector.
// The only accepted target must belong to this process's immediate Electron parent.
using System;
using System.IO;
using System.Threading;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Foundation;

[ComImport, Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IItemFactory {
    IntPtr CreateForWindow(IntPtr window, ref Guid iid);
}
class SyntheticCapture {
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind,
        [Out] IntPtr[] info, int size, out int returned);
    [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, uint driver, IntPtr software,
        uint flags, IntPtr levels, uint count, uint sdk, out IntPtr device, out uint feature, out IntPtr ctx);
    [DllImport("d3d11.dll")] static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgi,out IntPtr result);
    static volatile bool closed;
    static IntPtr window;
    static int parent;
    static void Verify() {
        int pid;
        if (closed || !IsWindowVisible(window) || IsIconic(window) ||
            GetWindowThreadProcessId(window,out pid)==0 || pid!=parent) throw new InvalidOperationException();
    }
    static string stage="setup";
    static IDirect3DDevice Device() {
        IntPtr raw,context,dxgi,device;
        uint feature;
        Marshal.ThrowExceptionForHR(D3D11CreateDevice(IntPtr.Zero,1,IntPtr.Zero,32,IntPtr.Zero,0,7,out raw,out feature,out context));
        Marshal.Release(context);
        Guid iid=new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
        stage="dxgi";
        Marshal.ThrowExceptionForHR(Marshal.QueryInterface(raw,ref iid,out dxgi));
        Marshal.Release(raw);
        stage="wrap";
        Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgi,out device));
        Marshal.Release(dxgi);
        stage="project";
        var value=(IDirect3DDevice)Marshal.GetObjectForIUnknown(device);
        Marshal.Release(device);
        return value;
    }
    static Bitmap ReadFrame(GraphicsCaptureItem item, IDirect3DDevice device) {
        Verify();
        var size=item.Size;
        if(size.Width<32 || size.Height<32 || size.Width>2560 || size.Height>1600) throw new InvalidOperationException();
        // Keep the same capture item, opening a fresh one-frame pool on demand.
        using(var pool=Direct3D11CaptureFramePool.CreateFreeThreaded(device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 1, size))
        using(var session=pool.CreateCaptureSession(item)) {
            session.StartCapture();
            for(int attempt=0;attempt<200;attempt++) {
                Verify();
                using(var frame=pool.TryGetNextFrame()) {
                    if(frame==null) { Thread.Sleep(5); continue; }
                    if(frame.ContentSize.Width!=size.Width || frame.ContentSize.Height!=size.Height) throw new InvalidOperationException();
                    var copy=SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface);
                    for(int i=0;i<200 && copy.Status==AsyncStatus.Started;i++) Thread.Sleep(5);
                    using(var pixels=copy.GetResults()) {
                        var bytes=new byte[size.Width*size.Height*4];
                        var buffer=new Windows.Storage.Streams.Buffer((uint)bytes.Length);
                        pixels.CopyToBuffer(buffer);
                        using(var reader=Windows.Storage.Streams.DataReader.FromBuffer(buffer)) reader.ReadBytes(bytes);
                        var b=new Bitmap(size.Width,size.Height,PixelFormat.Format32bppRgb);
                        var data=b.LockBits(new Rectangle(0,0,size.Width,size.Height),ImageLockMode.WriteOnly,b.PixelFormat);
                        try { Marshal.Copy(bytes,0,data.Scan0,bytes.Length); }
                        finally { b.UnlockBits(data); Array.Clear(bytes,0,bytes.Length); }
                        if(size.Width<=1280 && size.Height<=1280) return b;
                        using(b) {
                            double ratio=1280.0/Math.Max(size.Width,size.Height);
                            return new Bitmap(b,(int)(size.Width*ratio),(int)(size.Height*ratio));
                        }
                    }
                }
            }
            throw new TimeoutException();
        }
    }
    static byte[] Small(Bitmap full) {
        using(var small=new Bitmap(full,256,144)) {
            var data=small.LockBits(new Rectangle(0,0,256,144),ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
            var pixels=new byte[256*144*4];
            try { Marshal.Copy(data.Scan0,pixels,0,pixels.Length); }
            finally { small.UnlockBits(data); }
            return pixels;
        }
    }
    static byte[] Jpeg(Bitmap b, int quality) {
        using(var output=new MemoryStream())
        using(var options=new EncoderParameters(1)) {
            options.Param[0]=new EncoderParameter(Encoder.Quality,(long)quality);
            var codec=Array.Find(ImageCodecInfo.GetImageEncoders(),c=>c.MimeType=="image/jpeg");
            b.Save(output,codec,options);
            return output.ToArray();
        }
    }
    [MTAThread] static int Main(string[] args) {

        try {
            int returned;
            var info=new IntPtr[6];
            if(NtQueryInformationProcess(new IntPtr(-1),0,info,IntPtr.Size*6,out returned)!=0) return 2;
            parent=info[5].ToInt32();
            window=new IntPtr(long.Parse(args[0]));
            Verify();
            stage="bind";
            var factory=(IItemFactory)WindowsRuntimeMarshal.GetActivationFactory(typeof(GraphicsCaptureItem));
            var iid=new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
            var raw=factory.CreateForWindow(window,ref iid);
            var item=(GraphicsCaptureItem)Marshal.GetObjectForIUnknown(raw);
            Marshal.Release(raw);
            item.Closed += delegate { closed=true; };
            stage="device";
            using(var device=Device())
            using(var writer=new BinaryWriter(Console.OpenStandardOutput())) {
                Bitmap current=null;
                try {
                    string line;
                    while((line=Console.ReadLine())!=null) {
                        Verify();
                        stage="sample";
                        byte[] bytes;
                        if(line=="sample") {
                            if(current!=null) current.Dispose();
                            current=ReadFrame(item,device);
                            bytes=Small(current);
                        } else if(line=="discard") {
                            if(current!=null) current.Dispose();
                            current=null;
                            continue;
                        } else if((line=="78" || line=="55") && current!=null) bytes=Jpeg(current,int.Parse(line));
                        else return 3;
                        Verify();
                        if(line=="sample") {
                            var p=System.Diagnostics.Process.GetCurrentProcess();
                            writer.Write(bytes.Length+16);
                            writer.Write(p.TotalProcessorTime.TotalMilliseconds);
                            writer.Write((double)p.WorkingSet64/1048576);
                            p.Dispose();
                        } else writer.Write(bytes.Length);
                        writer.Write(bytes);
                        writer.Flush();
                        Array.Clear(bytes,0,bytes.Length);
                    }
                } finally { if(current!=null) current.Dispose(); }
            }
            return 0;
        } catch(Exception e) {
            Console.Error.WriteLine("WGC "+stage+" "+e.GetType().Name+" "+e.HResult);
            return 1;
        }
    }
}

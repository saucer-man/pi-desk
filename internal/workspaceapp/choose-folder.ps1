$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public static class FolderPicker {
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr window, StringBuilder title, int length);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr window);

    sealed class BrowserWindow : IWin32Window {
        public IntPtr Handle { get; set; }
    }

    [DllImport("user32.dll")]
    public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        [return: MarshalAs(UnmanagedType.LPWStr)] string GetDisplayName(uint kind);
    }

    // COM methods must appear in their native vtable order through GetResult.
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr types);
        void SetFileTypeIndex(uint index);
        uint GetFileTypeIndex();
        uint Advise(IntPtr events);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        uint GetOptions();
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        IShellItem GetFolder();
        IShellItem GetCurrentSelection();
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        [return: MarshalAs(UnmanagedType.LPWStr)] string GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        IShellItem GetResult();
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);

    public static string Choose(string start) {
        var clsid = new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7");
        var dialog = (IFileDialog)Activator.CreateInstance(Type.GetTypeFromCLSID(clsid));
        var iid = typeof(IShellItem).GUID;
        IShellItem folder;
        SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out folder);
        const uint pickFolders = 0x20, forceFileSystem = 0x40, fileSystemPath = 0x80058000;
        dialog.SetOptions(dialog.GetOptions() | pickFolders | forceFileSystem);
        dialog.SetFolder(folder);
        var browser = GetForegroundWindow();
        var title = new StringBuilder(256);
        GetWindowText(browser, title, title.Capacity);
        bool fromBrowser = title.ToString().IndexOf("Pi Desk", StringComparison.Ordinal) >= 0;
        int result;
        using (var owner = new Form { ShowInTaskbar = false, Opacity = 0, TopMost = true }) {
            // Keep the picker above its browser without disabling the browser across processes.
            if (fromBrowser) owner.Show(new BrowserWindow { Handle = browser });
            else owner.Show();
            result = dialog.Show(owner.Handle);
            if (fromBrowser && GetForegroundWindow() == owner.Handle) SetForegroundWindow(browser);
        }
        if (result == unchecked((int)0x800704C7)) return null; // User cancelled.
        Marshal.ThrowExceptionForHR(result);
        return dialog.GetResult().GetDisplayName(fileSystemPath);
    }
}
'@

# Set PER_MONITOR_AWARE_V2 before creating the owner and the native dialog.
[void][FolderPicker]::SetThreadDpiAwarenessContext([IntPtr](-4))
[Windows.Forms.Application]::EnableVisualStyles()
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Console]::Write([FolderPicker]::Choose($env:PI_DESK_BROWSE_START))

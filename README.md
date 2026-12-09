# GitBind

Review diffs and stage or unstage files from your phone against the same Git checkout you use on your PC.

## Run

Install Node.js 22 or newer and Git for Windows. In PowerShell, from the GitBind folder:

```powershell
node server.mjs 'C:\Users\Bysic\Documents\Projects\Alarmigo'
```

Open the URL printed by GitBind. The access fragment is a private token. Your browser remembers it for that origin, and restarting GitBind generates a new one.

## Connect your phone

In a second PowerShell window, run:

```powershell
tailscale serve --bg http://127.0.0.1:4782
```

Append the access fragment (the `#` and token from the local URL) to the private HTTPS URL printed by Tailscale. Open it on your phone with Tailscale connected. Keep the GitBind process and PC running. You can close the second PowerShell window.

Open a file diff on your phone, tap **Stage**, check **Staged Changes** in desktop VS Code, then **Unstage** on your phone.

This prototype works with one checkout and stages whole files. It supports staged and unstaged diffs, including new files. Commit and history are planned for a later version.

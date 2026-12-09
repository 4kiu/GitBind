# GitBind

Review diffs and stage or unstage files from your phone against the same Git checkout you use on your PC.

## Run

Install Node.js 22 or newer and Git for Windows. In PowerShell, from the GitBind folder:

```powershell
npm run dev
```

GitBind opens its own checkout the first time. To add another checkout, open **Switch repository**, enter the full folder path on the PC, and choose **Save & open**. GitBind remembers the saved folders and the last active repository. You can also open a checkout at launch with `npm run dev -- "C:\Projects\my-repo"`.

On your first visit, open the complete **Local access** link printed by GitBind. The access fragment is a private token. GitBind saves it in your Windows user profile, and the browser remembers it for that site across restarts. Keep the access link private.

While running npm run dev, the browser reloads automatically after HTML, CSS, or JavaScript edits. Changes to server.mjs require a restart.

## Connect from another network

Install Tailscale on your PC and phone and join the same tailnet. In PowerShell on the PC, run this once:

```powershell
tailscale serve --bg http://127.0.0.1:5173
```

Bookmark the private HTTPS URL Tailscale prints. The background proxy stays configured, so the only command you run to start GitBind after setup is `npm run dev`.

Open the plain **Phone access · Tailscale** URL with your phone signed in to the same Tailscale account as your PC. GitBind uses the verified Tailscale identity to connect automatically. For a different account, use the setup link printed by GitBind. Keep your PC awake and your phone connected to Tailscale while using GitBind.

## Connect on the local network

With `npm run dev` still running, connect your PC and phone to the same trusted Wi-Fi or local network. Open the **Phone setup** link for your PC's Wi-Fi or Ethernet adapter in your phone's browser. If Windows Firewall prompts you, allow Node.js on private networks.

When automatic Tailscale sign-in is active, GitBind listens on loopback and your phone connects through the Tailscale URL. Otherwise, the development server listens on all IPv4 interfaces and requires the access token for repository operations. Keep the setup link private. For a loopback-only server, use `node server.mjs`.

Open a file diff on your phone, tap **Stage**, check **Staged Changes** in desktop VS Code, then **Unstage** on your phone.

The active checkout is shared by browsers connected to the same GitBind process. GitBind stages whole files and supports staged and unstaged diffs, including new files, and committing staged changes.

// Also runs inside the packaged Chromium page via page.evaluate.
export function checkTerminal({ socket, workspaceId, windows }) {
  const ws = socket ?? new WebSocket(`ws://${location.host}/api/terminal/${workspaceId}`);
  return new Promise((resolve, reject) => {
    let stage = "connecting", output = "";
    const timer = setTimeout(() => finish("timed out"), windows ? 30000 : 15000);
    function finish(error) {
      clearTimeout(timer);
      ws.onmessage = ws.onerror = ws.onclose = ws.onopen = null;
      if (!socket && !error) ws.send(JSON.stringify({ type: "input", data: "exit\r" }));
      if (!socket || error) ws.close();
      if (error) reject(new Error(`PTY ${error} while ${stage} (${output.length} characters received)`));
      else resolve();
    }
    function sendCommand() {
      stage = "waiting for command output";
      const command = windows ? "Write-Output ('PI_DESK_' + 'PTY_OK')" : "printf '%s%s\\n' PI_DESK_ PTY_OK";
      ws.send(JSON.stringify({ type: "input", data: command + "\r" }));
    }
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "resize", cols: 100, rows: 25 }));
      if (windows) stage = "waiting for PowerShell prompt";
      else sendCommand();
    };
    ws.onerror = () => finish("connection failed");
    ws.onclose = event => finish("closed " + event.code);
    ws.onmessage = event => {
      const data = JSON.parse(event.data);
      if (data.type === "error") return finish(data.message);
      if (data.type === "exit") return finish("exited " + data.code);
      if (data.type !== "data") return;
      output += data.data;
      // ConPTY emits control sequences before PowerShell is ready to read input.
      if (stage === "waiting for PowerShell prompt") {
        if (/PS [^\r\n]*>/.test(output)) sendCommand();
      } else if (output.includes("PI_DESK_PTY_OK")) finish();
    };
  });
}

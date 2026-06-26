// Web-Pi offscreen document.
// A dumb, stateless relay sitting between the background service worker and the
// sandboxed iframe (sandbox.html) it hosts. It owns no logic: it just shuttles
// messages across the two boundaries it can see.
//
//   background ──chrome.runtime──▶ offscreen ──window.postMessage──▶ sandbox iframe
//   background ◀──chrome.runtime── offscreen ◀──window.message──── sandbox iframe
//
// Direction is disambiguated by the `target` field on chrome.runtime messages
// (so the side panel and other contexts ignore traffic meant for us / the bg),
// and by checking `event.source` for window messages (only our iframe counts).
//
// Protocol over chrome.runtime:
//   background → offscreen:  { target:'offscreen', kind:'run'|'primitive_result', ... }
//   offscreen → background:  { target:'background', kind:'primitive'|'result', ... }

const iframe = document.getElementById('sandbox') as HTMLIFrameElement;

// background → offscreen → sandbox iframe.
chrome.runtime.onMessage.addListener((message) => {
  const msg = message as Record<string, unknown> | null;
  if (!msg || typeof msg !== 'object' || msg.target !== 'offscreen') return;

  if (msg.kind === 'run' || msg.kind === 'primitive_result') {
    // Strip the routing field before handing it to the iframe.
    const { target: _target, ...rest } = msg;
    iframe.contentWindow?.postMessage(rest, '*');
  }
  // Never return true: we do not produce a synchronous/async response here.
});

// sandbox iframe → offscreen → background.
window.addEventListener('message', (event: MessageEvent) => {
  // Only trust messages originating from the iframe we host.
  if (event.source !== iframe.contentWindow) return;

  const msg = event.data as Record<string, unknown> | null;
  if (!msg || typeof msg !== 'object') return;

  if (msg.kind === 'primitive' || msg.kind === 'result') {
    chrome.runtime.sendMessage({ target: 'background', ...msg }).catch(() => {
      // Background may be momentarily unavailable; nothing actionable here.
    });
  }
});

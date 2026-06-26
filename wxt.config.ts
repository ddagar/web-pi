import { defineConfig } from 'wxt';

// Web-Pi — Manifest V3 config.
// Notes:
// - Side panel is the primary surface (chrome.sidePanel).
// - The sandbox page (entrypoints/sandbox/) is CSP-exempt and runs agent-generated
//   tool code, message-passing to allowlisted primitives in the background worker.
// - Host permissions are broad by default so the agent can act on arbitrary pages;
//   tighten as desired. activeTab + scripting drive DOM primitives.
export default defineConfig({
  manifest: {
    name: 'Web-Pi',
    description: 'A Pi-style minimal, provider-agnostic AI agent for the web.',
    version: '0.1.0',
    permissions: ['storage', 'tabs', 'activeTab', 'scripting', 'sidePanel', 'offscreen'],
    host_permissions: ['<all_urls>'],
    action: { default_title: 'Web-Pi' },
    side_panel: { default_path: 'sidepanel.html' },
    // Open the full-page manager (skills, commands, hooks, providers) in a tab.
    options_ui: { open_in_tab: true },
    // Keyboard shortcuts dispatched to the background service worker.
    commands: {
      'open-panel': {
        suggested_key: { default: 'Ctrl+Shift+P', mac: 'Command+Shift+P' },
        description: 'Open the Web-Pi side panel',
      },
      'new-chat': {
        suggested_key: { default: 'Ctrl+Shift+O', mac: 'Command+Shift+O' },
        description: 'Start a new Web-Pi chat',
      },
    },
    sandbox: {
      // Generated tool code executes here, exempt from the extension CSP.
      pages: ['sandbox.html'],
    },
    content_security_policy: {
      sandbox:
        "sandbox allow-scripts allow-forms; script-src 'self' 'unsafe-inline' 'unsafe-eval'; child-src 'self';",
    },
  },
  // Open the side panel when the toolbar icon is clicked.
  // (Registered in the background entrypoint via chrome.sidePanel API.)
});

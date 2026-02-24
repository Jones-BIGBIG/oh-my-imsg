#!/usr/bin/env bun
/**
 * oh-my-imsg - CLI Installer
 * 
 * Usage: bunx opencode-oh-my-imsg install
 */

import { $ } from "bun";

const CONFIG_DIR = process.env.XDG_CONFIG_HOME || `${process.env.HOME}/.config`;
const OPENCODE_CONFIG = `${CONFIG_DIR}/opencode/opencode.jsonc`;
const COMMAND_DIR = `${CONFIG_DIR}/opencode/command`;

interface InstallOptions {
  noTui?: boolean;
  disableContextRecovery?: boolean;
}

interface Config {
  plugin?: string[];
  [key: string]: any;
}

/**
 * Parse JSONC (JSON with comments)
 */
function parseJSONC(content: string): any {
  // Remove single-line comments
  let cleaned = content.replace(/\/\/.*$/gm, "");
  // Remove multi-line comments
  cleaned = cleaned.replace(/\/\*[\s\S]*?\*\//g, "");
  // Remove trailing commas
  cleaned = cleaned.replace(/,(\s*[}\]])/g, "$1");
  
  return JSON.parse(cleaned);
}

/**
 * Stringify to JSONC-like format
 */
function stringifyJSONC(obj: any, indent = 2): string {
  return JSON.stringify(obj, null, indent);
}

/**
 * Check if OpenCode config exists
 */
async function checkOpenCodeConfig(): Promise<boolean> {
  try {
    const file = Bun.file(OPENCODE_CONFIG);
    return await file.exists();
  } catch {
    return false;
  }
}

/**
 * Register plugin in OpenCode config
 */
async function registerPlugin(): Promise<void> {
  console.log("📝 Step 1: Register plugin in OpenCode config");
  
  const exists = await checkOpenCodeConfig();
  let config: Config = {};
  
  if (exists) {
    const file = Bun.file(OPENCODE_CONFIG);
    const content = await file.text();
    try {
      config = parseJSONC(content);
      console.log("✓ Found existing OpenCode config");
    } catch (error) {
      console.log("⚠️ Could not parse existing config, creating new one");
    }
  }
  
  // Add plugin
  if (!config.plugin) {
    config.plugin = [];
  }
  
  const pluginName = "opencode-oh-my-imsg";
  if (!config.plugin.includes(pluginName)) {
    config.plugin.push(pluginName);
    console.log(`✓ Added plugin: ${pluginName}`);
  } else {
    console.log("ℹ Plugin already registered");
  }
  
  // Write config
  const newContent = stringifyJSONC(config);
  await Bun.write(OPENCODE_CONFIG, newContent);
  console.log(`✓ Updated config at ${OPENCODE_CONFIG}`);
}

/**
 * Create command files
 */
async function createCommands(): Promise<void> {
  console.log("\n📝 Step 2: Create command files");
  
  // Ensure command directory exists
  await $`mkdir -p ${COMMAND_DIR}`.quiet();
  
  // Start command
  const startCommand = `---
description: Start iMessage remote control listening
---

# Start oh-my-imsg Control

You are starting the iMessage remote control feature.

## What this does

1. Begins polling for new iMessage messages every 5 seconds
2. Only processes messages from authorized senders
3. Executes commands and sends results back via iMessage

## Before Starting

Make sure you have:
- Configured your phone number or Apple ID as an allowed sender
- Granted Full Disk Access to Terminal/OpenCode
- Granted Automation permission for Messages

## Commands to Execute

Use the \`i-start\` tool to begin listening.

\`\`\`
i-start
\`\`\`

Optionally add a sender:

\`\`\`
i-start sender="+8613800138000"
\`\`\`
`;
  
  await Bun.write(`${COMMAND_DIR}/i-start.md`, startCommand);
  console.log("✓ Created /i-start command");
  
  // Stop command
  const stopCommand = `---
description: Stop iMessage remote control listening
---

# Stop oh-my-imsg Control

You are stopping the iMessage remote control feature.

## What this does

1. Stops polling for new messages
2. Returns to standby mode
3. Does not remove any configuration

## Command to Execute

Use the \`i-stop\` tool to stop listening.

\`\`\`
i-stop
\`\`\`
`;
  
  await Bun.write(`${COMMAND_DIR}/i-stop.md`, stopCommand);
  console.log("✓ Created /i-stop command");
  
  // Status command
  const statusCommand = `---
description: Check iMessage remote control status
---

# oh-my-imsg Control Status

Check the current status of the iMessage remote control feature.

## What this shows

- Current listening state
- Configured allowed senders
- Polling interval
- Last poll time
- Number of processed messages

## Command to Execute

Use the \`i-status\` tool to check status.

\`\`\`
i-status
\`\`\`
`;
  
  await Bun.write(`${COMMAND_DIR}/i-status.md`, statusCommand);
  console.log("✓ Created /i-status command");
}

/**
 * Create default config file
 */
async function createDefaultConfig(): Promise<void> {
  console.log("\n📝 Step 3: Create default config file");
  
  const configPath = `${process.env.HOME}/.oh-my-imsg.json`;
  const file = Bun.file(configPath);
  
  if (await file.exists()) {
    console.log("ℹ Config file already exists");
    return;
  }
  
  const defaultConfig = {
    allowedSenders: [
      // Add your phone number or Apple ID here
      // Example: "+8613800138000" or "your@email.com"
    ],
    pollInterval: 5000,
    commandTimeout: 30000,
    debug: false
  };
  
  const content = `{
  // Allowed senders - your phone number or Apple ID
  // Examples: "+8613800138000", "your@email.com"
  "allowedSenders": [],
  
  // Polling interval in milliseconds
  "pollInterval": 5000,
  
  // Command execution timeout in milliseconds
  "commandTimeout": 30000,
  
  // Enable debug logging
  "debug": false
}`;
  
  await Bun.write(configPath, content);
  console.log(`✓ Created config template at ${configPath}`);
  console.log("⚠️ Please edit this file to add your phone number or Apple ID");
}

/**
 * Check system permissions
 */
async function checkPermissions(): Promise<void> {
  console.log("\n📝 Step 4: Check system permissions");
  console.log("\n⚠️ Required permissions:");
  console.log("  1. Full Disk Access for Terminal/OpenCode");
  console.log("     System Preferences → Privacy & Security → Full Disk Access");
  console.log("     Add Terminal.app or OpenCode.app");
  console.log("\n  2. Automation permission for Messages");
  console.log("     Will be requested automatically when first accessing Messages");
  console.log("\n  3. Contacts access (optional, for name resolution)");
  console.log("     System Preferences → Privacy & Security → Contacts");
}

/**
 * Print usage instructions
 */
function printUsage(): void {
  console.log("\n" + "═".repeat(60));
  console.log("🎉 Setup complete!");
  console.log("═".repeat(60));
  console.log("\nNext steps:");
  console.log("  1. Edit ~/.oh-my-imsg.json to add your phone number");
  console.log("  2. Grant Full Disk Access to Terminal/OpenCode");
  console.log("  3. Restart OpenCode");
  console.log("  4. Use /i-start to begin listening");
  console.log("\nCommands available:");
  console.log("  /i-start  - Start listening");
  console.log("  /i-stop   - Stop listening");
  console.log("  /i-status - Check status");
  console.log("\nChat triggers:");
  console.log("  'i-start' - Start listening");
  console.log("  'i-stop' - Stop listening");
  console.log("\nResponse format:");
  console.log("  All responses will be prefixed with: 🤖｜");
  console.log("\n" + "═".repeat(60));
}

/**
 * Main install function
 */
async function install(options: InstallOptions = {}): Promise<void> {
  console.log("╔════════════════════════════════════════════════════════════╗");
  console.log("║     oh-my-imsg - Installer          ║");
  console.log("╚════════════════════════════════════════════════════════════╝");
  console.log("");
  
  try {
    await registerPlugin();
    await createCommands();
    await createDefaultConfig();
    await checkPermissions();
    printUsage();
  } catch (error) {
    console.error("\n❌ Installation failed:", error);
    process.exit(1);
  }
}

/**
 * CLI entry point
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];
  
  switch (command) {
    case "install":
      await install({
        noTui: args.includes("--no-tui"),
        disableContextRecovery: args.includes("--disable-context-recovery")
      });
      break;
    
    case "config":
      console.log("Opening config file...");
      await $`open -e ~/.oh-my-imsg.json`;
      break;
    
    case "help":
    case "--help":
    case "-h":
      console.log(`
oh-my-imsg

Commands:
  install    Install the plugin
  config     Open config file for editing
  help       Show this help message

Options:
  --no-tui                    Non-interactive mode
  --disable-context-recovery  Disable context recovery hook

Examples:
  bunx opencode-oh-my-imsg install
  bunx opencode-oh-my-imsg install --no-tui
  bunx opencode-oh-my-imsg config
`);
      break;
    
    default:
      if (command) {
        console.error(`Unknown command: ${command}`);
        console.log("Run 'bunx opencode-oh-my-imsg help' for usage.");
        process.exit(1);
      } else {
        // Default to install
        await install();
      }
  }
}

main().catch(console.error);

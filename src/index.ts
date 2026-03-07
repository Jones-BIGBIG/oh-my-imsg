/**
 * oh-my-imsg - iMessage remote control plugin for OpenCode
 * 
 * A plugin that enables remote control of OpenCode via iMessage.
 * Control your Mac mini from anywhere using your iPhone.
 * 
 * @author neal
 * @version 1.0.0
 */

import type { Plugin, PluginInput, Hooks, ToolDefinition } from "@opencode-ai/plugin";
import { z } from "zod";

// Define BunShell type locally since it's not exported via package.json
interface BunShellOutput {
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number;
  text(encoding?: BufferEncoding): string;
  json(): any;
  arrayBuffer(): ArrayBuffer;
  bytes(): Uint8Array;
  blob(): Blob;
}

interface BunShellPromise extends Promise<BunShellOutput> {
  quiet(): this;
  nothrow(): this;
  text(encoding?: BufferEncoding): Promise<string>;
}

interface BunShell {
  (strings: TemplateStringsArray, ...expressions: any[]): BunShellPromise;
}

// API type enumeration
type ApiType = "openai" | "claude" | "gemini" | "auto";

// Plugin configuration interface
interface PluginConfig {
  allowedSenders: string[];
  pollInterval: number;
  commandTimeout: number;
  debug: boolean;
  // LLM API configuration
  llm?: {
    baseURL: string;      // API base URL
    apiKey: string;       // API key
    model: string;        // Model name
    maxTokens?: number;   // Max tokens for response
    apiType?: ApiType;    // API type: "openai" | "claude" | "gemini" | "auto" (default: "auto")
  };
}

// iMessage message structure
interface iMessage {
  id: string;
  sender: string;
  content: string;
  timestamp: Date;
  isRead: boolean;
}

// Authorization option
interface AuthOption {
  number: number;
  label: string;
  action: string;
}

// Pending authorization request
interface PendingAuth {
  id: string;
  options: AuthOption[];
  createdAt: Date;
  callbackAction: string;
  description: string;
}

// Plugin state
interface PluginState {
  isListening: boolean;
  processedMessageIds: Set<string>;
  lastPollTime: Date | null;
  pollIntervalId: Timer | null;
  config: PluginConfig;
  shell: BunShell | null;
  pendingAuth: PendingAuth | null;
  // OpenCode client for AI interaction
  opencodeClient: any | null;
  // Session ID for AI conversation
  sessionID: string | null;
}

// Default configuration
const DEFAULT_CONFIG: PluginConfig = {
  allowedSenders: [],
  pollInterval: 5000,
  commandTimeout: 30000,
  debug: false
};

// Global plugin state
let state: PluginState = {
  isListening: false,
  processedMessageIds: new Set(),
  lastPollTime: null,
  pollIntervalId: null,
  config: DEFAULT_CONFIG,
  shell: null,
  pendingAuth: null,
  opencodeClient: null,
  sessionID: null
};

// Response prefix for all plugin messages
const RESPONSE_PREFIX = "🤖｜";

// Log file path
const LOG_FILE = `${process.env.HOME}/.oh-my-imsg.log`;
const MAX_LOG_SIZE = 1024 * 1024; // 1MB

/**
 * Rotate log file if too large
 */
function rotateLogIfNeeded(): void {
  try {
    const file = Bun.file(LOG_FILE);
    // Check size synchronously using spawn
    const result = Bun.spawnSync(["stat", "-f", "%z", LOG_FILE]);
    if (result.exitCode === 0) {
      const size = parseInt(result.stdout.toString().trim());
      if (size > MAX_LOG_SIZE) {
        // Rename old log
        Bun.spawnSync(["mv", LOG_FILE, `${LOG_FILE}.old`]);
      }
    }
  } catch {
    // Ignore rotation errors
  }
}

/**
  * Log with timestamp - writes to both console and file
  */
function log(message: string, level: "info" | "warn" | "error" | "debug" = "info"): void {
  if (level === "debug" && !state.config.debug) return;
  
  const timestamp = new Date().toISOString();
  const prefix = `[${timestamp}][${level.toUpperCase()}]`;
  const logLine = `${prefix} ${message}`;
  
  // Console output - only for warn/error to avoid noise
  // Info level only outputs important messages, debug is silent in console
  if (level === "warn" || level === "error") {
    console.log(`[iMessage-Remote]${logLine}`);
  }
  
  // File output - always write
  try {
    rotateLogIfNeeded();
    const escapedLine = logLine.replace(/'/g, "'\"'\"'");
    Bun.spawnSync(["sh", "-c", `echo '${escapedLine}' >> "${LOG_FILE}"`]);
  } catch {
    // Ignore file write errors
  }
}

/**
 * Get log file path
 */
function getLogFilePath(): string {
  return LOG_FILE;
}

/**
 * Read recent log entries
 */
function readLogs(lines: number = 100): string {
  try {
    const result = Bun.spawnSync(["tail", `-${lines}`, LOG_FILE]);
    if (result.exitCode === 0) {
      return result.stdout.toString();
    }
    return "无法读取日志文件";
  } catch (error) {
    return `读取日志失败: ${error}`;
  }
}

/**
 * Clear log file
 */
function clearLogs(): string {
  try {
    Bun.spawnSync(["rm", "-f", LOG_FILE, `${LOG_FILE}.old`]);
    return "日志已清空";
  } catch (error) {
    return `清空日志失败: ${error}`;
  }
}

/**
 * Execute AppleScript and return result
 */
async function runAppleScript(script: string): Promise<string> {
  try {
    const proc = Bun.spawn(["osascript", "-e", script], {
      stdout: "pipe",
      stderr: "pipe"
    });
    
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    const exitCode = await proc.exited;
    
    if (exitCode !== 0) {
      throw new Error(stderr || `AppleScript exited with code ${exitCode}`);
    }
    
    return stdout.trim();
  } catch (error) {
    log(`AppleScript execution failed: ${error}`, "error");
    throw error;
  }
}

/**
 * Extract text from attributedBody BLOB
 * The BLOB contains a streamtyped format like:
 * streamtyped@NSAttributedString NSObject NSString+<len><content>iI...
 * The <len> is a length byte (0x00-0xFF) that we need to skip
 */
function extractTextFromAttributedBody(attrBody: Uint8Array | null): string | null {
  if (!attrBody) return null;
  
  try {
    // Decode as UTF-8
    const text = new TextDecoder('utf-8', { fatal: false }).decode(attrBody);
    
    // Pattern 1: Find content between + and iI, skip first char (length byte)
    // Format: +<len><content>iI
    const plusIndex = text.indexOf('+');
    const iIIndex = text.indexOf('iI');
    
    if (plusIndex !== -1 && iIIndex !== -1 && iIIndex > plusIndex + 2) {
      // Skip the + and the length byte, extract until iI
      const content = text.substring(plusIndex + 2, iIIndex).trim();
      if (content.length > 0) {
        return content;
      }
    }
    
    // Pattern 2: @NSString+<content>* (alternative format)
    const match = text.match(/@NSString\+([^*]+)\*/);
    if (match && match[1]) {
      return match[1].trim();
    }
    
    return null;
  } catch {
    return null;
  }
}

/**
 * Get latest iMessage messages from SQLite database
 * Requires: Full Disk Access permission for Terminal/OpenCode
 */
async function getLatestMessages(): Promise<iMessage[]> {
  const dbPath = `${process.env.HOME}/Library/Messages/chat.db`;
  log(`Reading messages from database: ${dbPath}`, "debug");
  
  try {
    // Use sqlite3 CLI to query the database
    // Get both text field and attributedBody for complete message content
    const proc = Bun.spawn([
      "sqlite3",
      dbPath,
      "-separator",
      "|||",
      `
      SELECT 
        m.ROWID,
        h.id,
        m.text,
        hex(m.attributedBody),
        datetime(m.date/1000000000 + 978307200, 'unixepoch', 'localtime'),
        m.is_read,
        m.is_from_me
      FROM message m
      LEFT JOIN handle h ON m.handle_id = h.ROWID
      ORDER BY m.date DESC
      LIMIT 30;
      `
    ], {
      stdout: "pipe",
      stderr: "pipe"
    });
    
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    const exitCode = await proc.exited;
    
    if (exitCode !== 0) {
      log(`SQLite error: ${stderr}`, "error");
      return [];
    }
    
    if (!stdout.trim()) {
      log("No messages found in database", "debug");
      return [];
    }
    
    const messages: iMessage[] = [];
    const lines = stdout.trim().split("\n");
    log(`Found ${lines.length} messages in database`, "debug");
    
    for (const line of lines) {
      const parts = line.split("|||");
      if (parts.length >= 7) {
        const id = parts[0];
        const sender = parts[1] || "unknown";
        const text = parts[2] || "";
        const attributedBodyHex = parts[3] || "";
        const timestampStr = parts[4];
        const isRead = parts[5] === "1";
        const isFromMe = parts[6] === "1";
        
        // Determine content: prefer text field, fallback to attributedBody
        let content = text;
        if (!content && attributedBodyHex) {
          // Parse hex to bytes and extract text
          const bytes = hexToBytes(attributedBodyHex);
          content = extractTextFromAttributedBody(bytes) || "";
        }
        
        // Skip empty messages
        if (!content || content.trim().length === 0) continue;
        
        // Skip messages sent by this plugin (marked with 🤖｜ prefix)
        // Use includes() to handle any leading characters
        if (content.includes(RESPONSE_PREFIX)) continue;
        
        // Note: We include both isFromMe=0 and isFromMe=1 messages
        // because iCloud sync may mark iPhone messages as isFromMe=1
        // The key filter is the RESPONSE_PREFIX check above
        
        messages.push({
          id,
          sender,
          content,
          timestamp: new Date(timestampStr),
          isRead
        });
      }
    }
    
    return messages;
  } catch (error) {
    log(`Failed to get messages: ${error}`, "error");
    return [];
  }
}

/**
 * Convert hex string to Uint8Array
 */
function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

/**
 * Send iMessage reply
 * All responses must start with 🤖｜
 */
async function sendMessage(recipient: string, content: string): Promise<boolean> {
  log(`Sending message to ${recipient}: ${content.substring(0, 30)}...`, "debug");
  
  const prefixedContent = content.startsWith(RESPONSE_PREFIX) 
    ? content 
    : RESPONSE_PREFIX + content;
  
  const escapedContent = prefixedContent
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n");
  
  const script = `
    tell application "Messages"
      set targetService to 1st service whose service type = iMessage
      set targetBuddy to buddy "${recipient}" of targetService
      send "${escapedContent}" to targetBuddy
    end tell
  `;
  
  try {
    await runAppleScript(script);
    log(`✅ Message sent to ${recipient}: ${prefixedContent.substring(0, 50)}...`);
    return true;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    log(`❌ Failed to send message to ${recipient}: ${errorMsg}`, "error");
    return false;
  }
}

/**
 * Check if sender is authorized
 */
function isAuthorizedSender(sender: string): boolean {
  // 检查空发送者
  if (!sender || sender.trim() === "") {
    log("Empty sender rejected", "warn");
    return false;
  }
  
  if (state.config.allowedSenders.length === 0) {
    log("No allowed senders configured - rejecting all messages", "warn");
    return false;
  }
  
  const isAuthorized = state.config.allowedSenders.some(allowed => {
    // Normalize: keep alphanumeric, +, @, ., -
    // Remove only spaces and special characters that might differ
    const normalizedSender = sender.replace(/[^a-zA-Z0-9+@.\-]/g, "").toLowerCase();
    const normalizedAllowed = allowed.replace(/[^a-zA-Z0-9+@.\-]/g, "").toLowerCase();
    
    // 检查规范化后是否为空
    if (!normalizedSender || !normalizedAllowed) {
      return false;
    }
    
    // Match if one contains the other (handles partial matches like email domain)
    const match = normalizedSender === normalizedAllowed || 
                  normalizedSender.includes(normalizedAllowed) || 
                  normalizedAllowed.includes(normalizedSender);
    
    if (match) {
      log(`Sender ${sender} matched allowed sender ${allowed}`, "debug");
    }
    
    return match;
  });
  
  if (!isAuthorized) {
    log(`Sender ${sender} NOT in allowed list: ${state.config.allowedSenders.join(", ")}`, "warn");
  }
  
  return isAuthorized;
}

function detectApiType(baseURL: string): ApiType {
  const url = baseURL.toLowerCase();
  if (url.includes("anthropic.com") || url.includes("claude")) return "claude";
  if (url.includes("generativelanguage.googleapis.com") || url.includes("gemini")) return "gemini";
  return "openai";
}

async function callClaudeAPI(baseURL: string, apiKey: string, model: string, userMessage: string, maxTokens: number): Promise<string> {
  const apiURL = baseURL.endsWith("/v1") ? `${baseURL}/messages` : `${baseURL}/v1/messages`;
  
  const response = await fetch(apiURL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({
      model: model || "claude-3-5-sonnet-20241022",
      max_tokens: maxTokens,
      messages: [{ role: "user", content: userMessage }],
      system: "你是一个远程助手机器人。用户通过 iMessage 远程发送命令，你需要简洁地回答问题。回复要简短，适合手机阅读。"
    })
  });
  
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Claude API error: ${response.status} - ${errorText}`);
  }
  
  const data = await response.json() as { content?: Array<{ text?: string }> };
  return data.content?.[0]?.text || "❌ Claude 返回空响应";
}

async function callGeminiAPI(baseURL: string, apiKey: string, model: string, userMessage: string, maxTokens: number): Promise<string> {
  const modelName = model || "gemini-2.0-flash";
  let apiURL: string;
  
  if (baseURL.includes("generativelanguage.googleapis.com")) {
    apiURL = `${baseURL}/models/${modelName}:generateContent?key=${apiKey}`;
  } else {
    apiURL = `${baseURL}/models/${modelName}:generateContent`;
  }
  
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (!baseURL.includes("generativelanguage.googleapis.com")) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }
  
  const response = await fetch(apiURL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      contents: [{ parts: [{ text: userMessage }] }],
      generationConfig: { maxOutputTokens: maxTokens },
      systemInstruction: { parts: [{ text: "你是一个远程助手机器人。用户通过 iMessage 远程发送命令，你需要简洁地回答问题。回复要简短，适合手机阅读。" }] }
    })
  });
  
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini API error: ${response.status} - ${errorText}`);
  }
  
  const data = await response.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  return data.candidates?.[0]?.content?.parts?.[0]?.text || "❌ Gemini 返回空响应";
}

async function callOpenAIAPI(baseURL: string, apiKey: string, model: string, userMessage: string, maxTokens: number): Promise<string> {
  const apiURL = `${baseURL}/chat/completions`;
  
  const response = await fetch(apiURL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: model,
      messages: [
        { role: "system", content: "你是一个远程助手机器人。用户通过 iMessage 远程发送命令，你需要简洁地回答问题。回复要简短，适合手机阅读。" },
        { role: "user", content: userMessage }
      ],
      max_tokens: maxTokens
    })
  });
  
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI API error: ${response.status} - ${errorText}`);
  }
  
  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content || "❌ API 返回空响应";
}

async function callLLMAPI(userMessage: string, retries: number = 3): Promise<string> {
  if (!state.config.llm) {
    return "❌ LLM API 未配置。\n\n请在 ~/.oh-my-imsg.json 中添加:\n\"llm\": {\"baseURL\": \"...\", \"apiKey\": \"...\", \"model\": \"...\"}";
  }
  
  const { baseURL, apiKey, model, maxTokens = 500, apiType = "auto" } = state.config.llm;
  const detectedType = apiType === "auto" ? detectApiType(baseURL) : apiType;
  
  log(`Using API type: ${detectedType} (configured: ${apiType})`);
  
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      log(`Calling ${detectedType.toUpperCase()} API (attempt ${attempt}/${retries})`);
      
      let response: string;
      switch (detectedType) {
        case "claude":
          response = await callClaudeAPI(baseURL, apiKey, model, userMessage, maxTokens);
          break;
        case "gemini":
          response = await callGeminiAPI(baseURL, apiKey, model, userMessage, maxTokens);
          break;
        default:
          response = await callOpenAIAPI(baseURL, apiKey, model, userMessage, maxTokens);
      }
      
      log(`LLM response: ${response.substring(0, 50)}...`);
      return response;
      
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log(`API call failed (attempt ${attempt}): ${errorMessage}`, "error");
      
      if (attempt < retries) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        continue;
      }
      
      if (errorMessage.includes("401")) return "❌ API Key 无效，请检查配置。";
      if (errorMessage.includes("402")) return "❌ API 余额不足，请充值后重试。";
      if (errorMessage.includes("404")) return "❌ 模型不存在或 API 地址错误。";
      if (errorMessage.includes("429")) return "❌ API 请求过于频繁，请稍后再试。";
      
      return `❌ API 调用失败: ${errorMessage.substring(0, 50)}`;
    }
  }
  
  return "❌ API 调用失败: 超过重试次数";
}

async function sendMessageToOpenCode(userMessage: string): Promise<string> {
  try {
    log(`Sending to OpenCode: ${userMessage.substring(0, 50)}...`);
    
    // 直接调用 Modal API (更可靠)
    log(`Using Modal API fallback for reliability`);
    return await callLLMAPI(userMessage);
    
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log(`OpenCode communication error: ${errorMessage}`, "error");
    return `❌ 通信错误: ${errorMessage.substring(0, 100)}`;
  }
}

/**
 * Execute shell command (for special commands starting with $)
 */
async function executeShellCommand(command: string): Promise<string> {
  const dangerousPatterns = [
    /rm\s+-rf\s+\//,
    /mkfs/,
    /dd\s+if=/,
    />\s*\/dev\//,
    /:\(\)\{\s*:\|:\s*&\s*\};\s*:/,
    /curl.*\|\s*(ba)?sh/,
    /wget.*\|\s*(ba)?sh/
  ];
  
  for (const pattern of dangerousPatterns) {
    if (pattern.test(command)) {
      return "⚠️ 危险命令已被阻止执行";
    }
  }
  
  try {
    log(`Executing shell: ${command}`);
    
    const proc = Bun.spawn(["bash", "-c", command], {
      stdout: "pipe",
      stderr: "pipe"
    });
    
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    const exitCode = await proc.exited;
    
    let result = stdout;
    if (stderr && exitCode !== 0) {
      result = stderr;
    }
    
    if (result.length > 4000) {
      return result.substring(0, 4000) + "\n... (输出已截断)";
    }
    
    return result || "✅ 命令执行完成（无输出）";
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log(`Shell execution error: ${errorMessage}`, "error");
    return `❌ 执行错误: ${errorMessage}`;
  }
}

// ============================================
// 远程授权系统
// ============================================

/**
 * i-auth请求到用户手机
 */
async function sendAuthRequest(
  description: string,
  options: AuthOption[],
  recipient: string
): Promise<string> {
  const authId = `auth_${Date.now()}`;
  
  // 保存待处理的授权
  state.pendingAuth = {
    id: authId,
    options,
    createdAt: new Date(),
    callbackAction: "pending",
    description
  };
  
  // 构建消息
  let message = `需要授权：${description}\n\n`;
  for (const opt of options) {
    message += `[${opt.number}] ${opt.label}\n`;
  }
  message += "\n请回复数字";
  
  // 发送消息
  const success = await sendMessage(recipient, message);
  
  if (success) {
    log(`Auth request sent: ${authId}`);
    return `✅ 授权请求已发送，等待回复...`;
  } else {
    state.pendingAuth = null;
    return `❌ i-auth请求失败`;
  }
}

/**
 * 解析授权响应（纯数字）
 */
function parseAuthResponse(content: string): number | null {
  const trimmed = content.trim();
  const match = trimmed.match(/^(\d+)$/);
  if (match) {
    return parseInt(match[1]);
  }
  return null;
}

/**
 * 执行授权操作
 */
async function executeAuthAction(optionNumber: number): Promise<string> {
  if (!state.pendingAuth) {
    return "❌ 没有待处理的授权请求";
  }
  
  const option = state.pendingAuth.options.find(o => o.number === optionNumber);
  if (!option) {
    return `❌ 无效选项 [${optionNumber}]，请回复有效数字`;
  }
  
  log(`Executing auth action: [${optionNumber}] ${option.label}`);
  
  let result: string;
  
  switch (option.action) {
    case "backup_install":
      result = await backupAndInstallPlugin();
      break;
    case "backup":
      result = await backupConfig();
      break;
    case "status":
      result = getStatus();
      break;
    case "cancel":
      result = "操作已取消";
      break;
    case "debug_on":
      state.config.debug = true;
      result = "✅ 调试模式已开启";
      break;
    case "debug_off":
      state.config.debug = false;
      result = "✅ 调试模式已关闭";
      break;
    case "clear_logs":
      result = clearLogs();
      break;
    case "view_logs":
      result = readLogs(20);
      break;
    default:
      result = `执行: ${option.label}`;
  }
  
  // 清除待处理授权
  state.pendingAuth = null;
  
  return result;
}

/**
 * 备份并安装插件
 */
async function backupAndInstallPlugin(): Promise<string> {
  const configPath = `${process.env.HOME}/.config/opencode/opencode.jsonc`;
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").substring(0, 19);
  const backupPath = `${configPath}.bak.${timestamp}`;
  
  try {
    // 备份
    Bun.spawnSync(["cp", configPath, backupPath]);
    log(`Config backed up to: ${backupPath}`);
    
    // 读取当前配置
    const configFile = Bun.file(configPath);
    const configText = await configFile.text();
    
    // 检查是否已安装
    if (configText.includes("opencode-oh-my-imsg")) {
      return `✅ 插件已在配置中\n备份: ${backupPath}`;
    }
    
    // 添加插件到配置 - 使用环境变量获取路径
    const pluginPath = `file://${process.env.HOME}/opencode-oh-my-imsg`;
    let newConfig = configText;
    
    // 查找 plugin 数组并添加
    if (configText.includes('"plugin":')) {
      // 在 plugin 数组中添加
      newConfig = configText.replace(
        /"plugin":\s*\[([^\]]*)\]/,
        `"plugin": [$1, "${pluginPath}"]`
      );
    } else {
      // 添加 plugin 配置
      newConfig = configText.replace(
        /"disabled_providers":\s*\[\]/,
        `"disabled_providers": [],\n  "plugin": ["${pluginPath}"]`
      );
    }
    
    // 写入新配置
    await Bun.write(configPath, newConfig);
    log(`Plugin added to config`);
    
    return `✅ 已备份并安装\n备份: ${backupPath}\n请重启 OpenCode Desktop`;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    log(`Backup and install failed: ${errorMsg}`, "error");
    return `❌ 操作失败: ${errorMsg}`;
  }
}

/**
 * 仅备份配置
 */
async function backupConfig(): Promise<string> {
  const configPath = `${process.env.HOME}/.config/opencode/opencode.jsonc`;
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").substring(0, 19);
  const backupPath = `${configPath}.bak.${timestamp}`;
  
  try {
    Bun.spawnSync(["cp", configPath, backupPath]);
    log(`Config backed up to: ${backupPath}`);
    return `✅ 配置已备份\n${backupPath}`;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    return `❌ 备份失败: ${errorMsg}`;
  }
}

/**
 * 检查是否是授权响应
 */
function checkAuthResponse(content: string): boolean {
  // 如果有待处理的授权，且收到的是数字
  if (state.pendingAuth) {
    const num = parseAuthResponse(content);
    return num !== null;
  }
  return false;
}

/**
 * Process a single message
 */
async function processMessage(message: iMessage): Promise<void> {
  // 检查是否已处理
  if (state.processedMessageIds.has(message.id)) {
    log(`Message ${message.id} already processed, skipping`, "debug");
    return;
  }
  
  // 标记为已处理
  state.processedMessageIds.add(message.id);
  log(`Processing message ${message.id} from ${message.sender}`, "debug");
  
  // 检查发送者授权
  if (!isAuthorizedSender(message.sender)) {
    log(`Unauthorized sender blocked: ${message.sender}`, "warn");
    return;
  }
  
  // 检查空消息
  if (!message.content.trim()) {
    log(`Empty message from ${message.sender}, skipping`, "debug");
    return;
  }
  
  // 跳过插件自己发送的消息（包含 🤖｜ 前缀）
  if (message.content.includes(RESPONSE_PREFIX)) {
    log(`Skipping plugin message from ${message.sender}`, "debug");
    return;
  }
  
  log(`Processing message from ${message.sender}: ${message.content.substring(0, 50)}...`);
  
  // 清理消息内容：移除乱码和非打印字符
  const content = message.content
    .trim()
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '') // 移除控制字符
    .replace(/\uFFFD/g, '') // 移除替换字符
    .replace(/[^\x20-\x7E\u4E00-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/g, ''); // 保留 ASCII、中文、日韩文
  
  const contentLower = content.toLowerCase();
  
  // 优先检查授权响应（纯数字）
  if (checkAuthResponse(content)) {
    const optionNum = parseAuthResponse(content);
    if (optionNum !== null) {
      log(`Auth response received: [${optionNum}]`);
      const result = await executeAuthAction(optionNum);
      await sendMessage(message.sender, result);
      return;
    }
  }
  
  // Check i-stop command
  if (contentLower.includes("i-stop")) {
    log(`Stop command detected from ${message.sender}`);
    await stopListening();
    await sendMessage(message.sender, "Stopped remote monitoring");
    return;
  }

  // Check i-auth command
  if (contentLower.includes("i-auth")) {
    const options: AuthOption[] = [
      { number: 1, label: "Backup config & install plugin", action: "backup_install" },
      { number: 2, label: "Backup only", action: "backup" },
      { number: 3, label: "View status", action: "status" },
      { number: 4, label: "Cancel", action: "cancel" }
    ];
    const result = await sendAuthRequest("Plugin Installation", options, message.sender);
    await sendMessage(message.sender, result);
    return;
  }
  
  // 检查授权请求命令
  if (contentLower.includes("i-auth") || contentLower.includes("i-auth")) {
    const options: AuthOption[] = [
      { number: 1, label: "备份配置并安装插件", action: "backup_install" },
      { number: 2, label: "仅备份配置", action: "backup" },
      { number: 3, label: "i-status", action: "status" },
      { number: 4, label: "取消", action: "cancel" }
    ];
    const result = await sendAuthRequest("插件安装", options, message.sender);
    await sendMessage(message.sender, result);
    return;
  }
  
  // 核心功能：与 OpenCode 对话
  // 如果消息以 $ 开头，执行 shell 命令
  // 否则，发送给 OpenCode 进行对话
  let result: string;
  
  if (content.startsWith("$") && content.length > 1) {
    // Shell 命令模式：$ ls -la
    const shellCommand = content.substring(1).trim();
    log(`Shell mode: ${shellCommand}`);
    result = await executeShellCommand(shellCommand);
  } else {
    // 对话模式：直接与 OpenCode 对话
    log(`Chat mode: ${content}`);
    result = await sendMessageToOpenCode(content);
  }
  
  await sendMessage(message.sender, result);
}

/**
 * Poll for new messages
 */
async function pollMessages(): Promise<void> {
  if (!state.isListening) {
    log("Poll called but not listening, skipping", "debug");
    return;
  }
  
  log("Polling for new messages...", "debug");
  
  try {
    const messages = await getLatestMessages();
    log(`Found ${messages.length} messages to process`, "debug");
    
    let processedCount = 0;
    for (const message of messages) {
      await processMessage(message);
      processedCount++;
    }
    
    state.lastPollTime = new Date();
    
    if (processedCount > 0) {
      log(`Processed ${processedCount} messages in this poll`, "debug");
    }
    
    // 清理过期的消息 ID（保留最近 1000 条）
    if (state.processedMessageIds.size > 1000) {
      const ids = Array.from(state.processedMessageIds);
      state.processedMessageIds = new Set(ids.slice(-1000));
      log("Cleaned up old message IDs, keeping last 1000", "debug");
    }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    log(`Polling error: ${errorMsg}`, "error");
  }
}

/**
 * Start listening for iMessage commands
 */
async function startListening(): Promise<string> {
  if (state.isListening) {
    log("Start requested but already listening", "warn");
    return "⚠️ 监听已在运行中";
  }
  
  // 重新加载配置文件
  try {
    const configPath = `${process.env.HOME}/.oh-my-imsg.json`;
    const file = Bun.file(configPath);
    if (await file.exists()) {
      const content = await file.text();
      const config = JSON.parse(content);
      updateConfig(config);
      log(`Loaded config from ${configPath}`);
    }
  } catch (error) {
    log(`Failed to load config: ${error instanceof Error ? error.message : error}`, "warn");
  }
  
  if (state.config.allowedSenders.length === 0) {
    log("Start failed: no allowed senders configured", "error");
    return "❌ 请先配置允许发送者的手机号或 Apple ID";
  }
  
  state.isListening = true;
  state.lastPollTime = new Date();
  
  log(`Starting listening - interval: ${state.config.pollInterval}ms, senders: ${state.config.allowedSenders.join(", ")}`);
  
  state.pollIntervalId = setInterval(() => pollMessages(), state.config.pollInterval);
  
  await pollMessages();
  
  log("✅ Listening started successfully");
  return `✅ 已开始监听 iMessage 远程指令\n` +
         `📱 允许发送者: ${state.config.allowedSenders.join(", ")}\n` +
         `⏱️ 轮询间隔: ${state.config.pollInterval / 1000}秒\n` +
         `💬 对话模式：直接发送消息与 OpenCode 对话\n` +
         `🔧 Shell 模式：$命令（如 $ls -la）`;
}

/**
 * Stop listening for iMessage commands
 */
async function stopListening(): Promise<string> {
  if (!state.isListening) {
    log("Stop requested but not listening", "warn");
    return "⚠️ 监听未在运行";
  }
  
  state.isListening = false;
  
  if (state.pollIntervalId) {
    clearInterval(state.pollIntervalId);
    state.pollIntervalId = null;
  }
  
  // Clear session
  state.sessionID = null;
  
  log("✅ Stopped listening");
  return "✅ 已i-stop iMessage 远程指令";
}

/**
 * Get current status
 */
function getStatus(): string {
  return `📋 iMessage 远程控制状态\n` +
         `━━━━━━━━━━━━━━━━━━━━\n` +
         `状态: ${state.isListening ? "🟢 监听中" : "🔴 待机"}\n` +
         `会话: ${state.sessionID ? "🟢 已连接" : "⚪ 未创建"}\n` +
         `允许发送者: ${state.config.allowedSenders.length > 0 ? state.config.allowedSenders.join(", ") : "未配置"}\n` +
         `轮询间隔: ${state.config.pollInterval / 1000}秒\n` +
         `上次轮询: ${state.lastPollTime ? state.lastPollTime.toLocaleString() : "无"}\n` +
         `已处理消息: ${state.processedMessageIds.size}条\n` +
         `调试模式: ${state.config.debug ? "开启" : "关闭"}\n` +
         `日志文件: ${LOG_FILE}`;
}

/**
 * Update configuration
 */
function updateConfig(newConfig: Partial<PluginConfig>): void {
  if (newConfig.allowedSenders) {
    state.config.allowedSenders = newConfig.allowedSenders;
  }
  if (newConfig.pollInterval !== undefined) {
    state.config.pollInterval = newConfig.pollInterval;
  }
  if (newConfig.commandTimeout !== undefined) {
    state.config.commandTimeout = newConfig.commandTimeout;
  }
  if (typeof newConfig.debug === "boolean") {
    state.config.debug = newConfig.debug;
  }
  if (newConfig.llm) {
    state.config.llm = newConfig.llm;
  }
  
  log(`Config updated: ${JSON.stringify(state.config)}`);
}

/**
 * Define tools for OpenCode
 */
function defineTools(): Record<string, ToolDefinition> {
  return {
    "i-start": {
      description: "Start listening for iMessage remote commands",
      args: {
        sender: z.string().optional().describe("添加允许发送者的手机号或 Apple ID（可选）")
      },
      async execute(args: { sender?: string }) {
        if (args.sender) {
          if (!state.config.allowedSenders.includes(args.sender)) {
            state.config.allowedSenders.push(args.sender);
          }
        }
        
        return await startListening();
      }
    },
    
    "i-stop": {
      description: "Stop listening for iMessage remote commands",
      args: {},
      async execute() {
        return await stopListening();
      }
    },
    
    "i-status": {
      description: "View iMessage remote control status",
      args: {},
      async execute() {
        return getStatus();
      }
    },
    
    "i-config": {
      description: "Configure iMessage remote control settings",
      args: {
        senders: z.array(z.string()).optional().describe("允许发送者的手机号或 Apple ID 列表"),
        pollInterval: z.number().optional().describe("轮询间隔（毫秒）"),
        debug: z.boolean().optional().describe("启用调试日志"),
        llmBaseURL: z.string().optional().describe("LLM API base URL"),
        llmApiKey: z.string().optional().describe("LLM API key"),
        llmModel: z.string().optional().describe("LLM model name")
      },
      async execute(args: { senders?: string[]; pollInterval?: number; debug?: boolean; llmBaseURL?: string; llmApiKey?: string; llmModel?: string }) {
        const configUpdate: Partial<PluginConfig> = {
          allowedSenders: args.senders,
          pollInterval: args.pollInterval,
          debug: args.debug
        };
        if (args.llmBaseURL || args.llmApiKey || args.llmModel) {
          configUpdate.llm = {
            baseURL: args.llmBaseURL || state.config.llm?.baseURL || "",
            apiKey: args.llmApiKey || state.config.llm?.apiKey || "",
            model: args.llmModel || state.config.llm?.model || "",
            maxTokens: state.config.llm?.maxTokens,
            apiType: state.config.llm?.apiType
          };
        }
        updateConfig(configUpdate);
        return `✅ 配置已更新\n${getStatus()}`;
      }
    },
    
    "oh-my-imsg-test-send": {
      description: "测试发送 iMessage 消息",
      args: {
        recipient: z.string().describe("接收者手机号或 Apple ID"),
        message: z.string().describe("消息内容")
      },
      async execute(args: { recipient: string; message: string }) {
        const success = await sendMessage(args.recipient, args.message);
        return success 
          ? `✅ 消息已发送至 ${args.recipient}`
          : `❌ 消息发送失败`;
      }
    },
    
    "i-logs": {
      description: "查看插件日志，用于调试和问题排查",
      args: {
        lines: z.number().optional().describe("显示最后 N 行日志，默认 50"),
        level: z.enum(["all", "info", "warn", "error", "debug"]).optional().describe("过滤日志级别，默认 all")
      },
      async execute(args: { lines?: number; level?: string }) {
        const lines = args.lines || 50;
        const logs = readLogs(lines);
        
        if (args.level && args.level !== "all") {
          const filtered = logs.split("\n")
            .filter(line => line.includes(`[${args.level!.toUpperCase()}]`))
            .join("\n");
          return `📋 最近 ${lines} 条 ${args.level} 日志:\n${filtered || "无匹配日志"}`;
        }
        
        return `📋 最近 ${lines} 条日志:\n${logs || "日志文件为空"}`;
      }
    },
    
    "oh-my-imsg-clear-logs": {
      description: "清空插件日志文件",
      args: {},
      async execute() {
        return clearLogs();
      }
    },
    
    "oh-my-imsg-debug": {
      description: "启用/禁用调试模式，调试模式会输出更详细的日志",
      args: {
        enabled: z.boolean().describe("true 启用调试，false 禁用调试")
      },
      async execute(args: { enabled: boolean }) {
        state.config.debug = args.enabled;
        log(`Debug mode ${args.enabled ? "enabled" : "disabled"}`);
        return `✅ 调试模式已${args.enabled ? "启用" : "禁用"}\n日志文件: ${LOG_FILE}`;
      }
    }
  };
}

/**
 * Check chat message for trigger keywords
 */
/**
 * Check chat message for trigger keywords
 */
function checkMessageTriggers(content: string): "start" | "stop" | null {
  const normalized = content.toLowerCase().trim();
  
  if (normalized.includes("i-start")) {
    return "start";
  }
  
  if (normalized.includes("i-stop")) {
    return "stop";
  }
  
  return null;
}

const ohMyImsgPlugin: Plugin = async (input) => {
  const { client, project, directory, worktree, serverUrl, $ } = input;
  
  // Store client and shell reference
  state.shell = $;
  state.opencodeClient = client;
  
  log(`Plugin initialized for project: ${directory}`);
  
  // Load configuration from file if exists
  // Priority: 1. Project config 2. User home config
  try {
    // First try project-level config
    let configPath = `${directory}/.oh-my-imsg.json`;
    let file = Bun.file(configPath);
    
    // If not found, try user home config
    if (!(await file.exists())) {
      configPath = `${process.env.HOME}/.oh-my-imsg.json`;
      file = Bun.file(configPath);
    }
    
    if (await file.exists()) {
      const content = await file.text();
      const config = JSON.parse(content);
      updateConfig(config);
      log(`Loaded config from ${configPath}`);
    }
  } catch (error) {
    log(`Failed to load config: ${error instanceof Error ? error.message : error}`, "warn");
  }
  
  // Return hooks
  const hooks: Hooks = {
    // Provide tools
    tool: defineTools(),
    
    // Chat message hook - detect trigger keywords and capture sessionID
    "chat.message": async (input, output) => {
      // 捕获 sessionID - 总是记录，即使为空
      log(`chat.message hook triggered, sessionID: ${input.sessionID || 'undefined'}`, "debug");
      
      if (input.sessionID) {
        state.sessionID = input.sessionID;
        log(`✅ Captured sessionID: ${state.sessionID}`);
      } else {
        log(`⚠️ No sessionID in chat.message hook`, "warn");
      }
      
      // Get message content from parts
      let content = "";
      for (const part of output.parts) {
        if (part.type === "text") {
          content += (part as any).text || "";
        }
      }
      
      const trigger = checkMessageTriggers(content);
      
      if (trigger === "start") {
        log("Start trigger detected in chat message");
        // Start listening silently
        await startListening();
      } else if (trigger === "stop") {
        log("Stop trigger detected in chat message");
        await stopListening();
      }
    },
    
    // Event hook
    event: async (input) => {
      if (input.event.type === "session.idle") {
        log("Session idle", "debug");
      }
    }
  };
  
  return hooks;
};

// 只导出 default 插件函数和类型定义
// 不要导出任何字符串常量或函数，否则 OpenCode 会尝试调用它们
export default ohMyImsgPlugin;
export type { PluginConfig, iMessage, PluginState };

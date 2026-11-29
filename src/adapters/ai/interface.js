/**
 * AIProvider contract (every driver in this folder implements it).
 *
 * @typedef {{role: 'user'|'assistant', content: string}} ChatMessage
 * @typedef {{n: number, title: string, text: string, url?: string}} ContextChunk
 *
 * @typedef {object} ChatRequest
 * @property {string} model
 * @property {string} system
 * @property {ChatMessage[]} messages
 * @property {number} [maxTokens]
 * @property {(text: string) => void} [onDelta]   streaming callback
 * @property {ContextChunk[]} [context]           retrieved KB (already in `system`; the mock uses it directly)
 * @property {AbortSignal} [signal]
 *
 * @typedef {object} ChatResult
 * @property {string} text
 * @property {{input: number, output: number}} usage
 * @property {string} stopReason      'end' | 'max_tokens' | 'refusal'
 * @property {string} [servedModel]   model that actually answered (server-side fallback may differ)
 *
 * @typedef {object} AIProvider
 * @property {string} name
 * @property {boolean} isMock
 * @property {(req: ChatRequest) => Promise<ChatResult>} chat
 * @property {(texts: string[], opts: {model: string, dims?: number, inputType?: 'query'|'document'}) => Promise<{vectors: Float32Array[], tokens: number}>} [embed]
 * @property {(text: string) => Promise<{flagged: boolean, categories: string[]}>} [moderate]
 * @property {() => Promise<{ok: true, detail: string}>} validateKey   throws on an invalid key
 */
export {};

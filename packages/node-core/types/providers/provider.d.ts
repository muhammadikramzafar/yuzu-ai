export type Result = import("./result.js").Result;
export type ChatMessage = {
    /**
     * system, user or assistant (OpenAI-style, system first)
     */
    role: string;
    content: string;
};
export type GenerateOptions = {
    max_tokens?: number | undefined;
    temperature?: number | undefined;
    /**
     * seconds
     */
    connect_timeout?: number | undefined;
    /**
     * seconds
     */
    timeout?: number | undefined;
};
export type Provider = {
    generate: (messages: ChatMessage[], options?: GenerateOptions) => Promise<Result>;
    /**
     * unique slot name, e.g. "groq:openai/gpt-oss-20b"; used for cooldowns and usage logs
     */
    slot: () => string;
    provider: () => string;
    model: () => string;
};

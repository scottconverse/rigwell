// Stream-JSONRPC transport used by `rigwell eval` external harnesses.

export type JsonRpcRequest = {
  jsonrpc?: string;
  type: "request";
  id: string;
  method: string;
  params?: Record<string, unknown>;
};

export type JsonObject = Record<string, unknown>;

export type AdapterIo = {
  write(text: string): void;
  error(text: string): void;
};

export function encode(message: JsonObject): string {
  return JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n";
}

export function sendResponse(io: AdapterIo, id: string, result: JsonObject): void {
  io.write(encode({ type: "response", id, result }));
}

export function sendProtocolError(io: AdapterIo, id: string, message: string): void {
  io.write(encode({ type: "response", id, error: { code: -32000, message } }));
}

export function sendNotification(io: AdapterIo, notification: JsonObject): void {
  io.write(encode({ type: "notification", params: { notification } }));
}

/** Splits a byte stream into decoded lines, keeping a partial final line for the next chunk. */
export async function* lines(stream: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim()) yield line;
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) yield buffer;
}

export async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  yield* lines(stream);
}

export function parseRequest(line: string): JsonRpcRequest {
  const value: unknown = JSON.parse(line);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Protocol message must be an object");
  const message = value as Record<string, unknown>;
  if (message.type !== "request") throw new Error("Expected a request message");
  if (typeof message.id !== "string" || !message.id) throw new Error("Request is missing an id");
  if (typeof message.method !== "string" || !message.method) throw new Error("Request is missing a method");
  const params = message.params;
  if (params !== undefined && (typeof params !== "object" || params === null || Array.isArray(params))) {
    throw new Error("Request params must be an object");
  }
  return {
    type: "request",
    id: message.id,
    method: message.method,
    ...(params === undefined ? {} : { params: params as Record<string, unknown> }),
  };
}

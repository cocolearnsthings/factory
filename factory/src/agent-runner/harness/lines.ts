export async function* lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let chunksOfOpenLine: string[] = [];
  const joinOnlyAtLineEnd = (lastChunk: string): string => {
    chunksOfOpenLine.push(lastChunk);
    const line = chunksOfOpenLine.join("");
    chunksOfOpenLine = [];
    return line;
  };
  for await (const chunk of stream) {
    const parts = decoder.decode(chunk, { stream: true }).split("\n");
    for (const part of parts.slice(0, -1)) yield joinOnlyAtLineEnd(part);
    chunksOfOpenLine.push(parts.at(-1) ?? "");
  }
  const last = joinOnlyAtLineEnd(decoder.decode());
  if (last !== "") yield last;
}

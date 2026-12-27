declare module 'word-extractor' {
  export default class WordExtractor {
    extract(archivo: string | Buffer): Promise<{ getBody(): string }>;
  }
}

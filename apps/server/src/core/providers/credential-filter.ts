/** Hold a possible key prefix until it can be safely emitted or redacted. */
export class CredentialFilter {
  private pending = '';

  constructor(private readonly key: string) {}

  write(text: string): string {
    if (!this.key) return text;
    const buffer = this.pending + text;
    this.pending = '';
    let output = '';
    let offset = 0;
    let match = buffer.indexOf(this.key);
    while (match >= 0) {
      output += buffer.slice(offset, match) + '[redacted]';
      offset = match + this.key.length;
      match = buffer.indexOf(this.key, offset);
    }

    const tail = buffer.slice(offset);
    let length = Math.min(this.key.length - 1, tail.length);
    while (length > 0 && !tail.endsWith(this.key.slice(0, length))) length--;
    if (length) this.pending = tail.slice(-length);
    return output + tail.slice(0, tail.length - length);
  }

  flush() {
    const remaining = this.pending;
    this.pending = '';
    return remaining;
  }
}

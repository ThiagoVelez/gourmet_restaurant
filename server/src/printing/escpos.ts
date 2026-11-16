import iconv from 'iconv-lite';

export const WIDTH = 42;

const ESC = 0x1b;
const GS = 0x1d;

export const CMD = {
  init: Buffer.from([ESC, 0x40]),
  pc858: Buffer.from([ESC, 0x74, 19]),
  alignLeft: Buffer.from([ESC, 0x61, 0]),
  alignCenter: Buffer.from([ESC, 0x61, 1]),
  boldOn: Buffer.from([ESC, 0x45, 1]),
  boldOff: Buffer.from([ESC, 0x45, 0]),
  doubleHeightOn: Buffer.from([ESC, 0x21, 0x10]),
  normal: Buffer.from([ESC, 0x21, 0x00]),
  cut: Buffer.from([GS, 0x56, 66, 0]),
};

export function encode(text: string): Buffer {
  return iconv.encode(text, 'cp858');
}

export function decode(buf: Buffer): string {
  return iconv.decode(buf, 'cp858');
}

export function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) : s;
}

/** Left text and right text on one line of `width` columns. */
export function twoCol(left: string, right: string, width = WIDTH): string {
  const room = Math.max(1, width - right.length - 1);
  return truncate(left, room).padEnd(width - right.length, ' ') + right;
}

export function center(s: string, width = WIDTH): string {
  const t = truncate(s, width);
  return ' '.repeat(Math.floor((width - t.length) / 2)) + t;
}

export const RULE = '-'.repeat(WIDTH);

export class TicketBuilder {
  private parts: Buffer[] = [CMD.init, CMD.pc858];

  text(s = ''): this {
    this.parts.push(encode(s + '\n'));
    return this;
  }
  raw(b: Buffer): this {
    this.parts.push(b);
    return this;
  }
  center(s: string): this {
    return this.raw(CMD.alignCenter).text(s).raw(CMD.alignLeft);
  }
  bold(s: string): this {
    return this.raw(CMD.boldOn).text(s).raw(CMD.boldOff);
  }
  big(s: string): this {
    return this.raw(CMD.doubleHeightOn).text(s).raw(CMD.normal);
  }
  rule(): this {
    return this.text(RULE);
  }
  build(): Buffer {
    return Buffer.concat([...this.parts, encode('\n\n\n'), CMD.cut]);
  }
}

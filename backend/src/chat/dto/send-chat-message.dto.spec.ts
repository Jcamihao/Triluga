import { ValidationPipe } from '@nestjs/common';
import {
  isChatMessageTooLong,
  SendChatMessageDto,
} from './send-chat-message.dto';

// Mesmas opções do main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
  transformOptions: { enableImplicitConversion: true },
});
const run = (content: unknown) =>
  pipe.transform({ content }, { type: 'body', metatype: SendChatMessageDto });

describe('SendChatMessageDto (TRI-07)', () => {
  it('não converte número, objeto ou booleano em string', async () => {
    for (const value of [5, { a: 1 }, true, null]) {
      await expect(run(value)).rejects.toThrow();
    }
    await expect(run('oi')).resolves.toEqual({ content: 'oi' });
  });

  it('conta por code point: emoji vale 1 e seletor de variação não fura', () => {
    expect(
      isChatMessageTooLong(String.fromCodePoint(0x1f600).repeat(2000)),
    ).toBe(false);
    expect(
      isChatMessageTooLong(String.fromCodePoint(0x1f600).repeat(2001)),
    ).toBe(true);
    expect(
      isChatMessageTooLong(String.fromCodePoint(0xfe0f).repeat(2001)),
    ).toBe(true);
  });
});

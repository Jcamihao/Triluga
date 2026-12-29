import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, MaxLength } from 'class-validator';

export const CHAT_MESSAGE_MAX_LENGTH = 2000;

// Conta por code point (emoji vale 1). Usada pelo ChatService, que é a regra
// final para HTTP e WebSocket. O @MaxLength do class-validator é mais
// tolerante (ignora seletores de variação), por isso não basta sozinho.
export function isChatMessageTooLong(content: string) {
  return (
    content.length > CHAT_MESSAGE_MAX_LENGTH * 2 ||
    [...content].length > CHAT_MESSAGE_MAX_LENGTH
  );
}

export class SendChatMessageDto {
  @ApiProperty({
    description: 'Mensagem enviada para a conversa',
    maxLength: CHAT_MESSAGE_MAX_LENGTH,
  })
  // Sem isto, enableImplicitConversion transforma 5 ou {} em string.
  @Transform(({ obj }) => obj.content)
  @IsString()
  @MaxLength(CHAT_MESSAGE_MAX_LENGTH)
  content: string;
}

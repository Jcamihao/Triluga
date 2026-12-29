import { Test } from '@nestjs/testing';
import { AppModule } from './app.module';

describe('AppModule (injeção de dependência)', () => {
  // compile() instancia todos os providers sem disparar onModuleInit, então
  // não abre conexão com banco nem Redis.
  it('resolve todas as dependências', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    expect(moduleRef).toBeDefined();
    await moduleRef.close();
  }, 30000);
});

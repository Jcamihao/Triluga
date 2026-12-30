import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { ProfilesController } from './profiles.controller';
import { ProfilesService } from './profiles.service';

// Sobe o FileInterceptor de verdade: garante que o multer instalado aceita o
// upload legítimo e recusa o que passa dos limites da rota.
describe('upload de avatar (multer real)', () => {
  let app: INestApplication;
  const uploadMyAvatar = jest.fn().mockResolvedValue({ ok: true });
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const file = { filename: 'foto.png', contentType: 'image/png' };

  const upload = () => request(app.getHttpServer()).post('/profiles/me/avatar');

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProfilesController],
      providers: [{ provide: ProfilesService, useValue: { uploadMyAvatar } }],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use(
      (req: { user?: unknown }, _res: unknown, next: () => void): void => {
        req.user = { sub: 'u1' };
        next();
      },
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => uploadMyAvatar.mockClear());

  it('aceita um arquivo e entrega o conteúdo ao serviço', async () => {
    await upload().attach('file', png, file).expect(201);
    expect(uploadMyAvatar.mock.calls[0][1].buffer).toEqual(png);
  });

  it('recusa um segundo arquivo', async () => {
    await upload()
      .attach('file', png, file)
      .attach('file', png, file)
      .expect(400);
    expect(uploadMyAvatar).not.toHaveBeenCalled();
  });

  it.each(['campo', 'a[999999999]', 'a' + '[b]'.repeat(1000)])(
    'recusa campo de texto (%#)',
    async (name) => {
      await upload().field(name, 'x').attach('file', png, file).expect(400);
      expect(uploadMyAvatar).not.toHaveBeenCalled();
    },
  );

  it('recusa arquivo acima de 5 MB', async () => {
    await upload()
      .attach('file', Buffer.alloc(5 * 1024 * 1024 + 1), file)
      .expect(413);
    expect(uploadMyAvatar).not.toHaveBeenCalled();
  });
});

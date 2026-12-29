import { BadRequestException } from '@nestjs/common';
import { VehicleImagesService } from './vehicle-images.service';

// Upload em lote: se uma foto tem conteúdo inválido, nenhuma é gravada (TRI-09).
describe('VehicleImagesService.upload: conteúdo inválido em lote', () => {
  it('segunda foto inválida: nada é enviado ao storage nem gravado no banco', async () => {
    const prisma = {
      vehicle: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'v1',
          slug: null,
          ownerId: 'owner-1',
          images: [],
        }),
      },
      vehicleImage: { create: jest.fn() },
    };
    const storage = {
      assertImageContent: jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new BadRequestException('inválido')),
      uploadPublicFile: jest.fn(),
    };
    const cache = { del: jest.fn(), invalidateByPrefix: jest.fn() };
    const service = new VehicleImagesService(
      prisma as any,
      storage as any,
      cache as any,
    );

    const files = [
      {
        buffer: Buffer.from('a'),
        mimetype: 'image/png',
        originalname: 'a.png',
      },
      {
        buffer: Buffer.from('b'),
        mimetype: 'image/png',
        originalname: 'b.png',
      },
    ] as Express.Multer.File[];

    await expect(service.upload('owner-1', 'v1', files)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.uploadPublicFile).not.toHaveBeenCalled();
    expect(prisma.vehicleImage.create).not.toHaveBeenCalled();
  });
});

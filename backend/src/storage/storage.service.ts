import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { Client as MinioClient } from 'minio';
import type sharpFn from 'sharp';
import { sanitizeForLog } from '../common/utils/log-safe.util';

// sharp 0.35 publica os tipos como ESM e o build é CommonJS: `import * as sharp`
// não compila e o import padrão vira undefined em execução.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sharp = require('sharp') as typeof sharpFn;

type UploadFile = Pick<
  Express.Multer.File,
  'buffer' | 'mimetype' | 'originalname' | 'size'
>;

// Chaves de avatar geradas pelo servidor: users/<userId>/<uuid>.<ext> (atual)
// e users/<uuid>.<ext> (legado, sem subpasta). Qualquer outro formato é recusado.
export const AVATAR_OWNED_KEY_PATTERN =
  /^users\/([A-Za-z0-9_-]{1,64})\/[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9]{1,8}$/;
export const AVATAR_LEGACY_KEY_PATTERN =
  /^users\/[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9]{1,8}$/;
// Limite de pixels contra bomba de descompressão.
// 64 M cobre fotos de 48/50 MP de celular, que o app já aceitava.
const MAX_INPUT_PIXELS = 64_000_000;
const ALLOWED_IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp']);
const OWNER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly publicBucket: string;
  private readonly publicUrl: string;
  private readonly endpoint: string;
  private readonly client: MinioClient;

  constructor(private readonly configService: ConfigService) {
    this.publicBucket = this.configService.get<string>(
      'storage.bucket',
      'triluga-public',
    );
    this.publicUrl = this.configService
      .get<string>('storage.publicUrl', 'http://localhost:9000/triluga-public')
      .replace(/\/+$/, '');
    this.endpoint = this.configService.get<string>(
      'storage.endpoint',
      'localhost',
    );
    this.client = new MinioClient({
      endPoint: this.endpoint,
      port: this.configService.get<number>('storage.port', 9000),
      useSSL: this.configService.get<boolean>('storage.useSSL', false),
      accessKey: this.configService.get<string>(
        'storage.accessKey',
        'minioadmin',
      ),
      secretKey: this.configService.get<string>(
        'storage.secretKey',
        'minioadmin',
      ),
    });
  }

  async ensureBucketExists() {
    try {
      await this.ensureBucket(this.publicBucket);

      if (this.isCloudflareR2()) {
        this.logger.log(
          `Storage conectado via Cloudflare R2. Bucket validado: ${this.publicBucket}.`,
        );
        return;
      }

      await this.ensureBucketIsPublic(this.publicBucket);
      this.logger.log(
        `Storage conectado. Bucket validado: ${this.publicBucket}.`,
      );
    } catch (error) {
      this.logger.warn(
        `Não foi possível validar/criar os buckets do storage. Uploads podem falhar até o serviço ficar disponível. ${
          error instanceof Error ? error.message : 'Erro desconhecido'
        }`,
      );
    }
  }

  async uploadPublicFile(
    file: Express.Multer.File,
    folder: 'vehicles' | 'users',
    ownerId?: string,
  ) {
    if (folder === 'users' && (!ownerId || !OWNER_ID_PATTERN.test(ownerId))) {
      throw new Error('Upload em users/ exige ownerId seguro.');
    }
    const optimizedFile = await this.optimizePublicImage(file, folder);
    const prefix = folder === 'users' ? `users/${ownerId}` : folder;
    const objectKey = `${prefix}/${randomUUID()}.webp`;

    await this.putObject(this.publicBucket, objectKey, optimizedFile);

    return {
      key: objectKey,
      url: `${this.publicUrl}/${objectKey}`,
    };
  }

  async deleteObject(objectKey: string) {
    await this.deleteObjectFromBucket(this.publicBucket, objectKey);
  }

  private async ensureBucket(bucket: string) {
    const exists = await this.client.bucketExists(bucket);

    if (!exists) {
      await this.client.makeBucket(bucket);
    }
  }

  private async ensureBucketIsPublic(bucket: string) {
    const publicReadPolicy = {
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Principal: {
            AWS: ['*'],
          },
          Action: ['s3:GetBucketLocation'],
          Resource: [`arn:aws:s3:::${bucket}`],
        },
        {
          Effect: 'Allow',
          Principal: {
            AWS: ['*'],
          },
          Action: ['s3:GetObject'],
          Resource: [`arn:aws:s3:::${bucket}/*`],
        },
      ],
    };

    await this.client.setBucketPolicy(bucket, JSON.stringify(publicReadPolicy));
  }

  private isCloudflareR2() {
    return this.endpoint.endsWith('.r2.cloudflarestorage.com');
  }

  private async putObject(bucket: string, objectKey: string, file: UploadFile) {
    await this.client.putObject(bucket, objectKey, file.buffer, file.size, {
      'Content-Type': file.mimetype,
    });
  }

  // Formatos aceitos = os que o app aceita hoje (JPG, PNG, WebP). A decisão é
  // pelo conteúdo decodificado, nunca pelo MIME ou extensão enviados pelo cliente.
  private newImagePipeline(file: Express.Multer.File) {
    return sharp(file.buffer, {
      failOn: 'error',
      limitInputPixels: MAX_INPUT_PIXELS,
    });
  }

  private async decodeImageOrThrow(file: Express.Multer.File) {
    try {
      // O construtor do sharp lança de forma síncrona com buffer vazio.
      const pipeline = this.newImagePipeline(file);
      const metadata = await pipeline.metadata();
      if (!metadata.format || !ALLOWED_IMAGE_FORMATS.has(metadata.format)) {
        throw new Error('formato nao permitido');
      }
      // stats() decodifica todos os pixels (pega arquivo truncado) sem
      // materializar a imagem crua inteira na memória do Node.
      await pipeline.stats();
    } catch {
      throw new BadRequestException(
        'Arquivo de imagem inválido ou grande demais. Use JPG, PNG ou WebP com até 64 megapixels.',
      );
    }
  }

  // Valida o conteúdo antes de qualquer gravação (usado em uploads em lote).
  async assertImageContent(file: Express.Multer.File): Promise<void> {
    await this.decodeImageOrThrow(file);
  }

  // Sempre reencoda em WebP: o buffer original nunca é gravado, nem em erro.
  private async optimizePublicImage(
    file: Express.Multer.File,
    folder: 'vehicles' | 'users',
  ): Promise<UploadFile> {
    const size =
      folder === 'users'
        ? { width: 768, height: 768, quality: 78 }
        : { width: 1600, height: 1200, quality: 76 };

    await this.decodeImageOrThrow(file);

    let buffer: Buffer;
    try {
      buffer = await this.newImagePipeline(file)
        .rotate()
        .resize({
          width: size.width,
          height: size.height,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: size.quality, effort: 5 })
        .toBuffer();
    } catch {
      throw new BadRequestException(
        'Não foi possível processar a imagem. Use JPG, PNG ou WebP.',
      );
    }

    return {
      buffer,
      mimetype: 'image/webp',
      originalname: 'imagem.webp',
      size: buffer.length,
    };
  }

  private async deleteObjectFromBucket(bucket: string, objectKey: string) {
    await this.client.removeObject(bucket, objectKey);
  }

  // Devolve a chave sem validar o formato: quem apaga precisa checar o dono.
  getPublicObjectKeyFromUrl(url: string | null | undefined) {
    if (!url) {
      return null;
    }

    if (url.startsWith(`${this.publicUrl}/`)) {
      // URLs gravadas com MINIO_PUBLIC_URL terminado em "/" têm "//".
      return url.slice(this.publicUrl.length + 1).replace(/^\/+/, '');
    }

    try {
      const parsedUrl = new URL(url);
      const parsedPublicUrl = new URL(this.publicUrl);

      if (parsedUrl.origin !== parsedPublicUrl.origin) {
        return null;
      }

      const publicPath = parsedPublicUrl.pathname.replace(/\/+$/, '');

      if (!parsedUrl.pathname.startsWith(`${publicPath}/`)) {
        return null;
      }

      return decodeURIComponent(
        parsedUrl.pathname.slice(publicPath.length + 1),
      );
    } catch {
      this.logger.warn(
        `Nao foi possivel extrair a chave do arquivo publico: ${sanitizeForLog(url)}`,
      );
      return null;
    }
  }
}

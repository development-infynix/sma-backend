import { ConfigService } from '@nestjs/config';
import { InMemoryDisk, S3Disk, type StorageModuleOptions } from '@nestjs/storage';

export const FILES_DISK = 'files';

export function storageOptions(config: ConfigService): StorageModuleOptions {
  if (config.get<string>('NODE_ENV') === 'test') {
    return {
      default: FILES_DISK,
      disks: {
        [FILES_DISK]: new InMemoryDisk({
          signedUrls: {
            baseUrl: 'http://localhost/api/v1/files',
            keys: ['phase-four-in-memory-signing-key-32chars'],
          },
        }),
      },
    };
  }

  const bucket = config.get<string>('S3_BUCKET')?.trim();
  const endpoint = config.get<string>('AWS_ENDPOINT_URL_S3')?.trim();
  const region = config.get<string>('AWS_REGION')?.trim();
  const accessKeyId = config.get<string>('AWS_ACCESS_KEY_ID')?.trim();
  const secretAccessKey = config.get<string>('AWS_SECRET_ACCESS_KEY')?.trim();

  if (!bucket) throw new Error('S3_BUCKET is required.');
  if (!endpoint) throw new Error('AWS_ENDPOINT_URL_S3 is required.');

  return {
    default: FILES_DISK,
    disks: {
      [FILES_DISK]: new S3Disk({
        bucket,
        endpoint,
        region,
        credentials:
          accessKeyId && secretAccessKey
            ? { accessKeyId, secretAccessKey }
            : undefined,
        forcePathStyle: true,
      }),
    },
  };
}

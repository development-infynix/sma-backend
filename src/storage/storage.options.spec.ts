import { ConfigService } from '@nestjs/config';
import { InMemoryDisk, S3Disk } from '@nestjs/storage';
import { describe, expect, it } from 'vitest';
import { FILES_DISK, storageOptions } from './storage.options.js';

describe('storage options', () => {
  it('uses in-memory files in test mode', () => {
    const options = storageOptions(new ConfigService({ NODE_ENV: 'test' }));
    expect(options.default).toBe(FILES_DISK);
    expect(options.disks?.[FILES_DISK]).toBeInstanceOf(InMemoryDisk);
  });

  it('uses S3 outside test mode', () => {
    const options = storageOptions(new ConfigService({
      NODE_ENV: 'production',
      S3_BUCKET: 'reports',
      AWS_ENDPOINT_URL_S3: 'https://storage.example.com',
      AWS_REGION: 'ap-southeast-1',
      AWS_ACCESS_KEY_ID: 'key',
      AWS_SECRET_ACCESS_KEY: 'secret',
    }));
    expect(options.disks?.[FILES_DISK]).toBeInstanceOf(S3Disk);
  });

  it('refuses to start without the bucket or endpoint', () => {
    expect(() => storageOptions(new ConfigService({
      NODE_ENV: 'production',
      AWS_ENDPOINT_URL_S3: 'https://storage.example.com',
    }))).toThrow('S3_BUCKET is required.');
    expect(() => storageOptions(new ConfigService({
      NODE_ENV: 'production',
      S3_BUCKET: 'reports',
    }))).toThrow('AWS_ENDPOINT_URL_S3 is required.');
  });
});

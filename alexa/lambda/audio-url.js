/**
 * Resolves HTTPS URLs for rendered Alexa audio files.
 *
 * Supports two zero-maintenance hosting modes:
 * 1. Public HTTPS base URL via process.env.AUDIO_BASE_URL
 *    (e.g. GitHub Pages, Cloudflare R2, or a public S3 bucket)
 * 2. Alexa-Hosted S3 bucket (process.env.S3_PERSISTENCE_BUCKET) using
 *    temporary pre-signed HTTPS URLs (prefix: Media/audio/).
 */

export function createAudioUrlResolver({
  audioBaseUrl = process.env.AUDIO_BASE_URL,
  s3Bucket = process.env.S3_PERSISTENCE_BUCKET,
  s3Region = process.env.S3_PERSISTENCE_REGION || process.env.AWS_REGION || 'eu-west-1',
  s3Prefix = process.env.AUDIO_S3_PREFIX || 'Media/audio/',
} = {}) {
  if (audioBaseUrl) {
    const base = audioBaseUrl.replace(/\/+$/, '');
    return async (filename) => `${base}/${encodeURIComponent(filename)}`;
  }

  if (s3Bucket) {
    let cachedClient = null;
    return async (filename) => {
      const [{ S3Client, GetObjectCommand }, { getSignedUrl }] = await Promise.all([
        import('@aws-sdk/client-s3'),
        import('@aws-sdk/s3-request-presigner'),
      ]);
      if (!cachedClient) {
        cachedClient = new S3Client({ region: s3Region });
      }
      const key = `${s3Prefix.replace(/^\/+/, '')}${filename}`;
      const cmd = new GetObjectCommand({ Bucket: s3Bucket, Key: key });
      // Valid for 1 hour (far longer than any 5-minute loop segment)
      return getSignedUrl(cachedClient, cmd, { expiresIn: 3600 });
    };
  }

  throw new Error(
    'Keine Audio-Quelle konfiguriert: Bitte AUDIO_BASE_URL oder S3_PERSISTENCE_BUCKET setzen.',
  );
}

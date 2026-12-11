/**
 * AWS Lambda / Alexa-Hosted Skill entry point for Yukis Gewittersimulator.
 *
 * Uses S3 persistence (standard on Alexa-Hosted Skills via S3_PERSISTENCE_BUCKET)
 * with an automatic in-memory fallback for local execution.
 */
import { createSkill } from './skill.js';
import { createAudioUrlResolver } from './audio-url.js';

function createS3StateStore() {
  const bucket = process.env.S3_PERSISTENCE_BUCKET;
  const region = process.env.S3_PERSISTENCE_REGION || process.env.AWS_REGION || 'eu-west-1';

  if (!bucket) {
    const mem = new Map();
    return {
      async load(userId) { return mem.get(userId) || null; },
      async save(userId, state) { mem.set(userId, state); },
    };
  }

  let clientPromise = null;
  async function getClient() {
    if (!clientPromise) {
      clientPromise = import('@aws-sdk/client-s3').then(({ S3Client, GetObjectCommand, PutObjectCommand }) => ({
        client: new S3Client({ region }),
        GetObjectCommand,
        PutObjectCommand,
      }));
    }
    return clientPromise;
  }

  const keyFor = (userId) => `state/${encodeURIComponent(userId)}.json`;

  return {
    async load(userId) {
      const { client, GetObjectCommand } = await getClient();
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: keyFor(userId) }));
        const body = await res.Body.transformToString();
        return JSON.parse(body);
      } catch (err) {
        if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null;
        throw err;
      }
    },
    async save(userId, state) {
      const { client, PutObjectCommand } = await getClient();
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: keyFor(userId),
        Body: JSON.stringify(state),
        ContentType: 'application/json',
      }));
    },
  };
}

let cachedHandler = null;

export async function handler(event) {
  if (!cachedHandler) {
    const trackDurationMs = Number(process.env.TRACK_DURATION_SEC) > 0
      ? Number(process.env.TRACK_DURATION_SEC) * 1000
      : undefined;
    const fadeDurationMs = Number(process.env.FADE_DURATION_SEC) > 0
      ? Number(process.env.FADE_DURATION_SEC) * 1000
      : undefined;

    cachedHandler = createSkill({
      resolveUrl: createAudioUrlResolver(),
      store: createS3StateStore(),
      trackDurationMs,
      fadeDurationMs,
    });
  }
  return cachedHandler(event);
}

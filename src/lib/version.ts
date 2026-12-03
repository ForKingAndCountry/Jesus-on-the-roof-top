import pkg from '../../package.json';

/** "0.1.0", or "0.1.0+abc1234" when deployed on Vercel with a commit SHA. */
export function appVersion(commitSha = process.env.VERCEL_GIT_COMMIT_SHA): string {
  return commitSha ? `${pkg.version}+${commitSha.slice(0, 7)}` : pkg.version;
}

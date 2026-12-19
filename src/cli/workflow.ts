// Build the workflow as data so branch names and other settings never become
// shell source. Only public settings are serialized into the blog repository.
import { stringify } from 'yaml';

const checkout = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1';
const pagesJob = {
  needs: 'publish',
  if: "needs.publish.outputs.deploy == 'true'",
  'runs-on': 'ubuntu-24.04',
  'timeout-minutes': 15,
  permissions: { pages: 'write', 'id-token': 'write' },
  environment: { name: 'github-pages', url: '${{ steps.deployment.outputs.page_url }}' },
  steps: [
    {
      name: 'Deploy GitHub Pages',
      id: 'deployment',
      uses: 'actions/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346',
    },
  ],
};

export function workflow(pin: string, version: string, branch: string, pages: boolean, heartbeat: boolean) {
  const upload = pages
    ? {
        uses: 'actions/upload-pages-artifact@184611a949513b20f61dfa428290541c8711cfdf',
        with: { path: 'blog/public' },
      }
    : {
        uses: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
        with: { name: 'sideband-site', path: 'blog/public', 'if-no-files-found': 'error' },
      };
  return stringify(
    {
      name: 'Sideband · Automatic Transmission',
      on: {
        push: { branches: [branch] },
        workflow_dispatch: {},
        ...(heartbeat && { schedule: [{ cron: '17 4 * * *' }] }),
      },
      concurrency: { group: 'sideband-publisher', 'cancel-in-progress': false },
      permissions: {},
      jobs: {
        publish: {
          // Schedules run on the default branch. Always build the current tip of
          // the approved branch, including retries of an old workflow run.
          if: `github.event_name == 'schedule' || github.ref == 'refs/heads/${branch}'`,
          'runs-on': 'ubuntu-24.04',
          'timeout-minutes': 15,
          environment: 'sideband-publisher',
          permissions: { contents: 'write' },
          outputs: { deploy: '${{ steps.persist.outputs.deploy }}' },
          steps: [
            {
              name: 'Check out blog',
              uses: checkout,
              with: { ref: `refs/heads/${branch}`, path: 'blog', 'persist-credentials': false },
            },
            {
              name: 'Check out required checkpoint',
              uses: checkout,
              with: { ref: 'refs/heads/sideband-state', path: 'state', 'persist-credentials': false },
            },
            {
              name: 'Set up Node',
              uses: 'actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38',
              with: { 'node-version': '24', 'package-manager-cache': false },
            },
            {
              name: 'Install Sideband outside the blog',
              run: `npm install --prefix "$RUNNER_TEMP/tool" --ignore-scripts --no-audit --no-fund sideband-fm@${version}`,
            },
            {
              name: 'Restore, broadcast and verify',
              'working-directory': 'blog',
              env: {
                SIDEBAND_SIGNER: '${{ secrets.SIDEBAND_SIGNER }}',
                SIDEBAND_STATE_KEY: '${{ secrets.SIDEBAND_STATE_KEY }}',
              },
              run: `"$RUNNER_TEMP/tool/node_modules/.bin/sideband-fm" broadcast --ci --pin ${pin}`,
            },
            {
              name: 'Save checkpoint before deploying',
              id: 'persist',
              'working-directory': 'state',
              env: { GH_TOKEN: '${{ github.token }}' },
              run: `set -euo pipefail
previous=$(git rev-parse HEAD)
remote() { git -c credential.helper='!gh auth git-credential' "$@"; }
if ! git diff --quiet -- history.enc; then
  git add -- history.enc
  git -c user.name='Sideband' -c user.email='sideband@users.noreply.github.com' commit -m 'Update signed checkpoint'
  remote push --force-with-lease="refs/heads/sideband-state:$previous" origin HEAD:refs/heads/sideband-state
else
  # Re-check the remote even when re-deploying an unchanged checkpoint.
  [[ $(remote ls-remote --exit-code origin refs/heads/sideband-state | cut -f1) == "$previous" ]]
  if [[ "$GITHUB_EVENT_NAME" == schedule ]]; then exit 0; fi
fi
echo 'deploy=true' >> "$GITHUB_OUTPUT"`,
            },
            { name: 'Upload public site', if: "steps.persist.outputs.deploy == 'true'", ...upload },
          ],
        },
        ...(pages && { deploy: pagesJob }),
      },
    },
    { lineWidth: 0 },
  );
}

# Eeskia

Eeskia is a school management platform.

## GitHub and Netlify

1. Open a pull request in GitHub and review the [Security checks](.github/workflows/security-checks.yml). GitHub Actions runs unit tests, tests Firestore rules in the emulator, audits production dependencies, and builds the site.
2. After merging, find the matching commit in Netlify and confirm it published to the intended environment. Netlify deploys the website, Functions, and Edge Functions. Check the deploy log if the build or packaging fails.
3. Try the changed flow on the deployed site. For backend errors, check the Function or Edge Function logs in Netlify.

## Backend changes

Manage server-side environment variables in Netlify. Firebase handles authentication and Firestore, and Firestore rules have their own release step.

For a rules change, wait for the GitHub emulator checks to pass and the matching application commit to go live on Netlify. From that checkout, use the globally installed Firebase CLI signed in as an authorized operator.

- `npm run release:rules` publishes the rules and verifies the active version.
- `npm run release:indexes` publishes Firestore indexes. The live support account snapshot needs its new school-specific ticket, error, and administrator indexes to finish building before those sections can load.
- `npm run verify:production` checks the live app and rules without deploying.

## Local development

Use Node.js 22, run `npm ci`, then start the site with `npm run dev`. The default Firebase configuration points at production. Use an isolated Firebase project for testing changes that write data.

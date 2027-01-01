import type { Screen } from '../definition.js';
import { accessScreens } from './access.js';
import { channelScreens } from './channels.js';
import { caseScreens } from './cases.js';
import { connectScreens } from './connect.js';
import { contentScreens } from './content.js';
import { evidenceScreens } from './evidence.js';
import { figureScreens } from './figures.js';
import { knowledgeScreens } from './knowledge.js';
import { billingScreens, planScreens } from './plan.js';
import { platformScreens } from './platform.js';
import { serveScreens } from './serve.js';
import { trialScreens } from './trials.js';
import { watchScreens } from './watch.js';
import { workflowScreens } from './workflows.js';

export const SCREENS: readonly Screen[] = Object.freeze([...watchScreens, ...evidenceScreens, ...figureScreens, ...planScreens, ...serveScreens, ...caseScreens, ...channelScreens, ...workflowScreens, ...connectScreens, ...contentScreens, ...knowledgeScreens, ...accessScreens, ...platformScreens, ...billingScreens, ...trialScreens]);

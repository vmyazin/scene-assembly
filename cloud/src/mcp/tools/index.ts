import type { AnyTool } from '../tool';
import { getCharacterTool, listCharactersTool } from './characters';
import { cancelJob, dismissJob, finalizeDraft, generate, getJobTool, listJobsTool, resumeJobTool } from './jobs';
import { deleteAssetTool, getSpend, listAssetsTool, viewAsset } from './library';
import { estimateCost, listModels } from './models';
import { addReference } from './references';

/** Every tool the MCP server offers, in the order an agent should meet them. */
export const TOOLS: AnyTool[] = [listModels, listCharactersTool, getCharacterTool, estimateCost, addReference, generate, finalizeDraft, getJobTool, listJobsTool, cancelJob, resumeJobTool, dismissJob, listAssetsTool, viewAsset, deleteAssetTool, getSpend];

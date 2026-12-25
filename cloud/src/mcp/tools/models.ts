import * as z from 'zod';
import { describeModels, type AgentProvider } from '../../../../lib/account/model-schema';
import { estimateCloudJob } from '../../../../lib/spend/estimate';
import { CLOUD_PROVIDERS, enabledProviders } from '../../providers';
import { previewCharge } from '../budget';
import { defineTool } from '../tool';
import { compiledSummary, compiledView, connectedProviders, describeEstimate, requestShape } from './request';
import { familyOf } from '../routing/families';
import { planRoute } from '../routing/plan';
import { familyRankings } from '../routing/rankings';
import { routingSentence, routingView } from '../routing/record';
import { recentProviderHealth } from '../routing/reliability';

export const listModels = defineTool({
  name: 'list_models',
  title: 'List models',
  description: 'Models this account can run right now: providers whose key is connected on the account and that are enabled for background generation. Without filters it returns a compact list; pass provider and modelId to get each input mode\'s settings (fields with options, bounds and defaults), how many reference images it takes, and whether it edits a source video. Each model has a family id shared by every provider that sells it; families lists, for each model more than one provider sells, its routes cheapest first at default settings. Pass a family id as modelId (without provider) to see all of its routes, and to generate on the cheapest.',
  kind: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({
    provider: z.enum(CLOUD_PROVIDERS).optional(),
    modelId: z.string().max(256).optional(),
    mediaType: z.enum(['image', 'video']).optional(),
    inputMode: z.enum(['text', 'image', 'frames', 'reference', 'edit']).optional(),
  }),
  async run(ctx, args) {
    const connected = await connectedProviders(ctx.env, ctx.agent.user_id);
    const providers = enabledProviders(ctx.env).filter(provider => connected.includes(provider) && (!args.provider || provider === args.provider)) as AgentProvider[];
    const detailed = Boolean(args.provider || args.modelId);
    const described = describeModels(providers, ctx.now());
    // A modelId that is no provider's id may be a family id: every route of that model.
    const byFamily = Boolean(args.modelId) && !described.some(model => model.modelId === args.modelId);
    const filtered = described
      .filter(model => (!args.modelId || (byFamily ? familyOf(model) === args.modelId : model.modelId === args.modelId)) && (!args.mediaType || model.mediaType === args.mediaType))
      .map(model => ({ ...model, modes: model.modes.filter(mode => !args.inputMode || mode.mode === args.inputMode) }))
      .filter(model => model.modes.length > 0);
    const models = filtered
      .map(model => detailed ? { ...model, family: familyOf(model) } : {
        provider: model.provider, modelId: model.modelId, label: model.label, mediaType: model.mediaType, family: familyOf(model),
        ...(model.price ? { price: model.price } : {}),
        ...(model.deprecated ? { deprecated: true } : {}),
        ...(model.retiresAt ? { retiresAt: model.retiresAt, ...(model.replacedBy ? { replacedBy: model.replacedBy } : {}) } : {}),
        inputModes: model.modes.map(mode => mode.mode),
      });
    // Ranked over every route of the families matched, so an exact id that is
    // also one provider's (fal's `nano-banana-3`) shows the routes generate
    // would weigh for it when provider is left out.
    const matched = new Set(filtered.map(model => `${model.mediaType}:${familyOf(model)}`));
    const routes = args.modelId && !args.provider
      ? described
        .filter(model => matched.has(`${model.mediaType}:${familyOf(model)}`))
        .map(model => ({ ...model, modes: model.modes.filter(mode => !args.inputMode || mode.mode === args.inputMode) }))
        .filter(model => model.modes.length > 0)
      : filtered;
    const families = familyRankings(routes, await recentProviderHealth(ctx.env, ctx.agent.user_id, ctx.now()), ctx.now(), Boolean(ctx.agent.allow_unknown_cost));
    const text = !providers.length && !args.provider
      ? 'No provider is available to this agent. Ask the person to connect a provider key on their Scene Assembly account page.'
      : models.length ? `${models.length} model${models.length === 1 ? '' : 's'} available.${detailed ? '' : ' Pass provider and modelId to see a model\'s settings.'}${families.length ? ` ${families.length} of them ${families.length === 1 ? 'is' : 'are'} sold by more than one provider; families ranks their routes cheapest first. Leave out provider on generate to run the cheapest.` : ''}`
        : 'No model matches those filters.';
    return { structured: { models, connectedProviders: providers, families }, text };
  },
});

export const estimateCost = defineTool({
  name: 'estimate_cost',
  title: 'Estimate cost',
  description: 'Price a generate request before running it, and check it against this agent\'s 24-hour spend limit. Takes the same fields as generate. Without provider it shows the route generate would choose (the cheapest connected provider for this model and these settings), every route it compared with its price, and the fallback route; see routing. Settings left out are filled with the model\'s defaults exactly as generate will fill them, and the response echoes them in values. With characters (or an @handle in the prompt) the response also has compiled: the prompt that will be sent, which view of which character sits in which reference slot, and any views that did not fit.',
  kind: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object(requestShape),
  async run(ctx, args) {
    const plan = await planRoute(ctx, args);
    const prepared = plan.chosen.prepared;
    const request = plan.chosen.request;
    const figure = estimateCloudJob(request, ctx.now());
    const outcome = await previewCharge(ctx.env, ctx.agent, figure, ctx.now());
    return {
      structured: {
        provider: request.provider, modelId: request.modelId,
        costUsd: figure.costUsd, confidence: figure.confidence, ...(figure.note ? { note: figure.note } : {}),
        values: request.values, ...(prepared.scene ? { compiled: compiledView(prepared.scene) } : {}), budget: outcome.status, allowed: outcome.ok,
        ...(outcome.ok ? {} : { refusal: outcome.code, ...(outcome.code === 'budget_exceeded' ? { roomAt: outcome.roomAt } : {}) }),
        routing: routingView(plan),
      },
      text: `${describeEstimate(figure, outcome)}${prepared.scene ? ` ${compiledSummary(prepared.scene)}` : ''} ${routingSentence(plan)}`,
    };
  },
});

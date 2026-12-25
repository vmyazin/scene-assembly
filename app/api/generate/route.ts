// app/api/generate/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { geminiGenerate } from '@/lib/engines/gemini';
import { pollinationsGenerate } from '@/lib/engines/pollinations';
import { cloudflareGenerate } from '@/lib/engines/cloudflare';
import { createKieTask, getKieTask } from '@/lib/kie/client';
import { resolveKieVariant, validateKieInput } from '@/lib/kie/catalog';
import { editPromptMode, materializeEditReferences, parseEditReferencePlan } from '@/lib/providers/edit-references';
import type { KieInputMode, KieProtocol } from '@/lib/kie/types';
import { fetchAsBase64, getAdapter, isProviderId } from '@/lib/providers';
import { findModel, resolveModel, retirementSuccessor } from '@/lib/providers/catalog';
import { ProviderError, type ProviderId } from '@/lib/providers/types';
import { floorRejection, honoredModeration } from '@/lib/moderation/guard';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isInputMode(value: unknown): value is KieInputMode {
  return value === 'text' || value === 'image' || value === 'edit';
}

function isProtocol(value: unknown): value is KieProtocol {
  return value === 'market' || value === 'veo';
}

async function handleKieRequest(body: Record<string, unknown>, request: NextRequest) {
  try {
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (!apiKey) {
      return NextResponse.json({ success: false, error: 'Kie API key is required' }, { status: 400 });
    }

    if (body.operation === 'status') {
      if (typeof body.taskId !== 'string' || !isProtocol(body.protocol)) {
        return NextResponse.json({ success: false, error: 'Task ID and Kie protocol are required' }, { status: 400 });
      }

      const task = await getKieTask({ apiKey, protocol: body.protocol, taskId: body.taskId });
      return NextResponse.json({ success: true, task });
    }

    if (typeof body.modelId !== 'string' || !isInputMode(body.inputMode) || typeof body.prompt !== 'string') {
      return NextResponse.json({ success: false, error: 'A Kie model, mode, and prompt are required' }, { status: 400 });
    }

    const uploadUrls = Array.isArray(body.uploadUrls)
      ? body.uploadUrls.filter((url): url is string => typeof url === 'string')
      : [];
    const values = isRecord(body.values)
      ? Object.fromEntries(
          Object.entries(body.values).filter((entry): entry is [string, string | number | boolean] =>
            typeof entry[1] === 'string' || typeof entry[1] === 'number' || typeof entry[1] === 'boolean'
          )
        )
      : {};
    const blocked = floorRejection(body.prompt);
    if (blocked) return blocked;
    const moderation = await honoredModeration({
      requested: values.moderation,
      prompt: body.prompt,
      hasReferences: uploadUrls.length > 0,
      request,
    });
    if (moderation === 'relaxed') values.moderation = 'relaxed';
    else delete values.moderation;
    const variant = resolveKieVariant(body.modelId, body.inputMode);
    if (editPromptMode(variant.edit?.references) === 'required' && !body.prompt.trim()) {
      return NextResponse.json({ success: false, error: 'A Kie model, mode, and prompt are required' }, { status: 400 });
    }
    let references;
    try {
      if (body.inputMode === 'edit' && variant.edit?.references && body.editReferencePlan !== undefined) {
        const images = uploadUrls.slice(0, Math.max(0, uploadUrls.length - 1));
        const plan = parseEditReferencePlan(body.editReferencePlan, images.length);
        references = { ...materializeEditReferences(variant.edit.references, images, plan), video: uploadUrls[uploadUrls.length - 1] };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid edit references.';
      return NextResponse.json({ success: false, error: message }, { status: 400 });
    }
    const validationError = validateKieInput(variant, { prompt: body.prompt, uploadUrls, references });
    if (validationError) {
      return NextResponse.json({ success: false, error: validationError }, { status: 400 });
    }
    const task = await createKieTask({
      apiKey,
      variant,
      prompt: body.prompt.trim(),
      uploadUrls,
      values,
      references,
    });

    return NextResponse.json({ success: true, ...task });
  } catch (error: unknown) {
    const status =
      error !== null && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
        ? error.status
        : 500;
    const message = error instanceof Error ? error.message : 'Kie could not process this request.';
    return NextResponse.json({ success: false, error: message }, { status });
  }
}

/**
 * Runware / Atlas Cloud / CometAPI images. All three answer with a hosted URL
 * (Comet's GPT models with base64), so the bytes are resolved here and the
 * response looks exactly like every other engine's to the client.
 */
async function handleProviderRequest(provider: ProviderId, body: Record<string, unknown>, request: NextRequest) {
  const adapter = getAdapter(provider);
  try {
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (!apiKey) {
      return NextResponse.json(
        { success: false, error: `A ${adapter.label} API key is required` },
        { status: 400 }
      );
    }
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) {
      return NextResponse.json({ success: false, error: 'Prompt is required' }, { status: 400 });
    }

    const config = isRecord(body.config) ? body.config : {};
    // Reference images arrive as bare base64 (the client strips the data: prefix);
    // every provider here wants a data URI or URL.
    const images = Array.isArray(body.images)
      ? body.images
          .filter((image): image is string => typeof image === 'string' && image.length > 0)
          .map((image) => (image.startsWith('data:') || image.startsWith('http') ? image : `data:image/png;base64,${image}`))
      : [];

    const blocked = floorRejection(prompt);
    if (blocked) return blocked;
    const requestedModel = typeof body.model === 'string' ? body.model : undefined;
    // One clock for the remap and the check below, so they cannot straddle a removal instant.
    const at = Date.now();
    const model = resolveModel(provider, 'image', requestedModel, at);
    const catalogModel = findModel(provider, model);
    // A choice past its dated retirement runs on the successor (FLUX.1 [schnell]
    // → Z-Image Turbo on Atlas). Z-Image Turbo takes no image, so a reference
    // from the old choice is refused here rather than dropped and billed.
    const handedOver = retirementSuccessor(provider, requestedModel, at);
    if (handedOver && images.length > 0 && !handedOver.modes.includes('image')) {
      return NextResponse.json(
        { success: false, error: `${findModel(provider, requestedModel!)?.label ?? requestedModel} has been retired, and ${handedOver.label} makes images from text only. Remove the reference image or pick a model that takes one.` },
        { status: 400 }
      );
    }
    const imagesForLevel = images;
    const moderation = await honoredModeration({
      requested: body.moderation,
      prompt,
      hasReferences: imagesForLevel.length > 0,
      request,
    });
    if (provider === 'piapi' && images.length > 14) return NextResponse.json({success:false,error:'Nano Banana 2 accepts up to 14 references.'},{status:400});
    const result = await adapter.generateImage({
      apiKey,
      model,
      prompt,
      // Trimmed to what the model documents it accepts.
      images: catalogModel?.maxInputImages ? images.slice(0, catalogModel.maxInputImages) : images,
      // PiAPI takes the studio's label as written; Atlas resolves it through the
      // catalog, because only some of its models publish a tier at all and the
      // ones that do spell it lowercase. Either way the label is what travels.
      // A Runware or Comet model sends a tier only when its entry lists sizes
      // (Ideogram 4.6, Nano Banana 3); the adapter resolves the label against
      // that list.
      ...(provider === 'piapi' || provider === 'atlas'
        ? {resolution: typeof config.imageSize === 'string' ? config.imageSize : '1K'}
        : (provider === 'runware' || provider === 'comet') && catalogModel?.sizes?.length && typeof config.imageSize === 'string'
          ? {resolution: config.imageSize}
          : {}),
      aspectRatio: typeof config.aspectRatio === 'string' ? config.aspectRatio : undefined,
      ...(catalogModel?.backgrounds?.some((option) => option.value === config.background)
        ? { background: config.background as 'auto' | 'opaque' | 'transparent' }
        : {}),
      imageInput: catalogModel?.imageInput,
      // Only a quality the model lists travels; anything else is the adapter's default.
      ...(catalogModel?.qualities?.options.some((option) => option.value === config.quality)
        ? { quality: config.quality as string }
        : {}),
      // What the images are for (P-Image-2). Only a role the model lists
      // travels, and only with images; the adapter refuses a bad combination.
      ...(images.length > 0 && catalogModel?.referenceUses?.options.some((option) => option.value === config.referenceUse)
        ? { referenceUse: config.referenceUse as string }
        : {}),
      ...(moderation === 'relaxed' ? { moderation } : {}),
    });

    const media = result.base64
      ? { base64: result.base64, mimeType: result.mimeType ?? 'image/png' }
      : await fetchAsBase64(result.url as string, provider);

    return NextResponse.json({
      success: true,
      imageData: media.base64,
      mimeType: media.mimeType,
      cost: result.cost,
    });
  } catch (error: unknown) {
    const status = error instanceof ProviderError ? error.status : 500;
    const message =
      error instanceof Error ? error.message : `${adapter.label} could not process this request.`;
    return NextResponse.json({ success: false, error: message }, { status });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    if (isRecord(body) && body.engine === 'kie') return handleKieRequest(body, request);
    if (isRecord(body) && isProviderId(body.engine)) return handleProviderRequest(body.engine, body, request);
    const { engine = 'gemini', prompt, images, config, apiKey, cfAccountId, cfToken, model } = body;

    if (!prompt && !images?.length) {
      return NextResponse.json(
        { success: false, error: 'Prompt or image is required' },
        { status: 400 }
      );
    }
    if (typeof prompt === 'string') {
      const blocked = floorRejection(prompt);
      if (blocked) return blocked;
    }

    let result;
    if (engine === 'pollinations') {
      result = await pollinationsGenerate({ prompt, aspectRatio: config?.aspectRatio });
    } else if (engine === 'cloudflare') {
      if (!cfAccountId || !cfToken) {
        return NextResponse.json(
          { success: false, error: 'Cloudflare Account ID and API token are required' },
          { status: 400 }
        );
      }
      result = await cloudflareGenerate({ prompt, accountId: cfAccountId, token: cfToken });
    } else {
      if (!apiKey) {
        return NextResponse.json(
          { success: false, error: 'API key is required' },
          { status: 400 }
        );
      }
      result = await geminiGenerate({
        prompt,
        images,
        config,
        apiKey,
        ...(typeof model === 'string' ? { model } : {}),
      });
    }

    return NextResponse.json({
      success: true,
      imageData: result.imageData,
      mimeType: result.mimeType,
      // Only Gemini reports it; the free engines leave it undefined and JSON drops it.
      usage: result.usage,
    });
  } catch (error: unknown) {
    console.error('Generation error:', error);
    const message = error instanceof Error ? error.message : 'Failed to generate image';
    return NextResponse.json(
      {
        success: false,
        error: message,
        details: message,
      },
      { status: 500 }
    );
  }
}

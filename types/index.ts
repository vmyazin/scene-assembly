// types/index.ts
export interface Feature {
  id: string;
  name: string;
  description: string;
  icon: string;
  thumbnail: string;
  category: 'generation' | 'editing' | 'special';
  requiresImage: boolean;
  requiresMultipleImages: boolean;
  maxImages?: number;
  examplePrompt?: string;
}

export interface GenerationConfig {
  // Only ratios the Gemini image model supports (per @google/genai ImageConfig).
  aspectRatio?: '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '9:16' | '16:9' | '21:9';
  /**
   * `1.5K` and `3K` are Atlas Seedream 5.5 tiers; `0.5K`, `0.75K`, `1.5K` and
   * `2.5K` are Runware P-Image-2 tiers.
   * `8K` is Nano Banana 3's top tier (Gemini, fal, Kie, Runware, Comet).
   */
  imageSize?: '0.5K' | '0.75K' | '1K' | '1.5K' | '2K' | '2.5K' | '3K' | '4K' | '8K';
  useGoogleSearch?: boolean;
  /** fal Nano Banana 2.1 and 3 `thinking_level`. Medium is the vendor default. */
  thinkingLevel?: 'minimal' | 'medium' | 'high';
  /** GPT Image, Seedream Flash, Seedream 5.5 and Nano Banana 3. Absent leaves the vendor default. */
  background?: 'auto' | 'opaque' | 'transparent';
  /** Runware Ideogram 4.6 `settings.quality`. Absent means the catalog default. */
  quality?: string;
  /** What attached images are for, from the model's `referenceUses` (P-Image-2). Absent means its default. */
  referenceUse?: string;
}

export interface GenerationRequest {
  prompt: string;
  images?: string[]; // base64 encoded images
  config?: GenerationConfig;
  featureId: string;
  apiKey: string;
}

export interface GenerationResponse {
  success: boolean;
  imageData?: string; // base64 encoded
  text?: string;
  error?: string;
}

export const FEATURES: Feature[] = [
  {
    id: 'text-to-image',
    name: 'Text to Image Generation',
    description: 'Transform your ideas into stunning visuals instantly. Generate photorealistic images from simple text descriptions - from interior design to fantasy landscapes.',
    icon: '✨',
    thumbnail: '/thumbnails/desert-cat.jpg',
    category: 'generation',
    requiresImage: false,
    requiresMultipleImages: false,
    examplePrompt: 'A wide shot of a modern, well-lit living room with a prominent blue sofa in the center, hardwood floors, and large windows with natural light',
  },
  {
    id: 'image-editing',
    name: 'AI Image Editing & Transformation',
    description: 'Upload any image and transform it with AI precision. Change colors, swap objects, modify styles, or reimagine entire scenes while maintaining photorealistic quality.',
    icon: '🎨',
    thumbnail: '/thumbnails/image-editing-cat.jpg',
    category: 'editing',
    requiresImage: true,
    requiresMultipleImages: false,
    examplePrompt: 'Change the blue sofa to be a vintage, brown leather chesterfield sofa with tufted buttons and wooden legs',
  },
  {
    id: 'multi-image-compose',
    name: 'Multi-Image Composition Studio',
    description: 'Combine up to 14 images seamlessly. Perfect for fashion visualization, product mockups, virtual try-ons, and creative compositions. Transfer clothing, merge scenes, or create impossible combinations.',
    icon: '🖼️',
    thumbnail: '/thumbnails/office-group-photo.jpeg',
    category: 'editing',
    requiresImage: true,
    requiresMultipleImages: true,
    maxImages: 14,
    examplePrompt: 'Take the elegant dress from the first image and have the person from the second image wearing it, maintaining realistic lighting and fit',
  },
  {
    id: 'search-grounding',
    name: 'Real-Time Search Visualization',
    description: 'Generate images powered by live Google Search data. Create visualizations of current weather, stock trends, sports scores, news events, and real-world information with up-to-date accuracy.',
    icon: '🔍',
    thumbnail: '/thumbnails/weather-forecast.jpg',
    category: 'generation',
    requiresImage: false,
    requiresMultipleImages: false,
    examplePrompt: 'Create an artistic visualization of the current weather forecast for the next 5 days in San Francisco, showing temperature changes and conditions',
  },
  {
    id: 'social-media-thumbnail',
    name: 'Viral Thumbnail Generator',
    description: 'Create scroll-stopping YouTube and social media thumbnails that demand attention. Automatically adds dramatic expressions, bold text overlays, arrows, and viral aesthetics proven to boost engagement.',
    icon: '🚀',
    thumbnail: '/thumbnails/viral-youtube-thumbnail.jpg',
    category: 'special',
    requiresImage: true,
    // One photo is enough; the rest are optional props, logos or style. The
    // first upload is the subject (see featureImagePrompt).
    requiresMultipleImages: false,
    maxImages: 4,
    examplePrompt: 'Person with shocked, excited expression discovering something amazing, dramatic lighting, with energy and urgency in the scene',
  },
  {
    id: 'style-transfer',
    name: 'Style Transfer & Artistic Transformation',
    description: 'Apply artistic styles to your images. Transform photos into paintings, match the aesthetic of reference images, or create unique artistic interpretations. From oil paintings to watercolors, anime to impressionism.',
    icon: '🎭',
    thumbnail: '/thumbnails/style-transfer-fox-overhead.jpg',
    category: 'editing',
    requiresImage: true,
    requiresMultipleImages: true,
    maxImages: 2,
    examplePrompt: 'Apply the artistic style and color palette from the first image to the content of the second image, creating a stylized masterpiece',
  },
];

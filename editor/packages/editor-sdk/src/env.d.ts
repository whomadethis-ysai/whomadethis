// Next.js inlines NEXT_PUBLIC_* values at build time.
declare const process: {
  env: {
    NEXT_PUBLIC_API_BASE?: string;
    NEXT_PUBLIC_SDK_TREE_SHA256?: string;
    NEXT_PUBLIC_AI_MODE?: string;
    NEXT_PUBLIC_JUDGE_DISCLOSURE?: string;
    NEXT_PUBLIC_VARIANT?: string;
    NEXT_PUBLIC_PREVIEW?: string;
    NEXT_PUBLIC_BUTTONS?: string;
    NODE_ENV?: string;
    NEXT_PUBLIC_UNIFIED_SURVEY_PREVIEW?: string;
  };
};

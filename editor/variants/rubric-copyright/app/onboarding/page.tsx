"use client";

import Onboarding from "./Onboarding";

export default function Page() {
  return <Onboarding officialText={process.env.NEXT_PUBLIC_STUDY_CONSENT_TEXT ?? ""} />;
}

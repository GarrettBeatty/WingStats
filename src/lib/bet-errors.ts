import { NextResponse } from "next/server";
import { BetError } from "@/lib/betting";

/** Turn a betting error into a JSON response; anything unexpected is a 500. */
export function betErrorResponse(error: unknown, what: string) {
  if (error instanceof BetError) return NextResponse.json({ error: error.message }, { status: error.status });
  console.error(`Error ${what}:`, error);
  return NextResponse.json({ error: `Failed ${what}` }, { status: 500 });
}

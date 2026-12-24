const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_INDEX = new Map([...BASE58_ALPHABET].map((character, index) => [character, index]));

function decodeBase58(value: string): Uint8Array {
  if (!value || typeof value !== "string") throw new Error("Invalid base58 public key.");
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_INDEX.get(character);
    if (digit === undefined) throw new Error("Invalid base58 character in Solana address.");
    decoded = decoded * 58n + BigInt(digit);
  }
  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes += 1;
  const bytes: number[] = [];
  while (decoded > 0n) {
    bytes.unshift(Number(decoded & 255n));
    decoded >>= 8n;
  }
  const result = new Uint8Array(leadingZeroes + bytes.length);
  result.set(bytes, leadingZeroes);
  if (result.length !== 32) throw new Error("Solana public keys and blockhashes must decode to 32 bytes.");
  return result;
}

function encodeShortVector(value: number): number[] {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid Solana compact length.");
  const bytes: number[] = [];
  let remaining = value;
  while (remaining >= 0x80) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  bytes.push(remaining);
  return bytes;
}

export interface PhoenixInstructionDto {
  programId: string;
  keys: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
  data: number[];
}

export interface UnsignedSolanaTransaction {
  serializedTxBase64: string;
  blockhash: string;
  lastValidBlockHeight: number | null;
  transactionSizeBytes: number;
  instructionCount: number;
  requiredSignerCount: number;
  feePayer: string;
}

export async function buildUnsignedLegacyTransaction(
  instructions: PhoenixInstructionDto[],
  feePayer: string,
  rpcUrl = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
): Promise<UnsignedSolanaTransaction> {
  if (!Array.isArray(instructions) || instructions.length === 0) {
    throw new Error("Phoenix returned no transaction instructions.");
  }
  const rpcResponse = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "arrakis-blockhash",
      method: "getLatestBlockhash",
      params: [{ commitment: "confirmed" }],
    }),
    signal: AbortSignal.timeout(8_000),
  });
  const rpcPayload = await rpcResponse.json().catch(() => ({})) as Record<string, unknown>;
  const rpcResult = typeof rpcPayload.result === "object" && rpcPayload.result !== null
    ? rpcPayload.result as Record<string, unknown> : {};
  const value = typeof rpcResult.value === "object" && rpcResult.value !== null
    ? rpcResult.value as Record<string, unknown> : {};
  const blockhash = typeof value.blockhash === "string" ? value.blockhash : "";
  if (!rpcResponse.ok || !blockhash) {
    throw new Error("Could not obtain a recent Solana mainnet blockhash.");
  }
  const lastValidBlockHeight = typeof value.lastValidBlockHeight === "number" ? value.lastValidBlockHeight : null;

  type AccountMeta = { pubkey: string; isSigner: boolean; isWritable: boolean; order: number };
  const metas = new Map<string, AccountMeta>();
  let order = 0;
  const addMeta = (pubkey: string, isSigner: boolean, isWritable: boolean) => {
    decodeBase58(pubkey);
    const existing = metas.get(pubkey);
    if (existing) {
      existing.isSigner ||= isSigner;
      existing.isWritable ||= isWritable;
    } else {
      metas.set(pubkey, { pubkey, isSigner, isWritable, order: order++ });
    }
  };

  addMeta(feePayer, true, true);
  for (const instruction of instructions) {
    if (!instruction || typeof instruction.programId !== "string" || !Array.isArray(instruction.keys) || !Array.isArray(instruction.data)) {
      throw new Error("Phoenix returned a malformed instruction.");
    }
    for (const key of instruction.keys) {
      if (!key || typeof key.pubkey !== "string" || typeof key.isSigner !== "boolean" || typeof key.isWritable !== "boolean") {
        throw new Error("Phoenix returned a malformed account meta.");
      }
      addMeta(key.pubkey, key.isSigner, key.isWritable);
    }
    addMeta(instruction.programId, false, false);
    if (instruction.data.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new Error("Phoenix returned invalid instruction data.");
    }
  }

  const accounts = [...metas.values()].sort((a, b) => {
    if (a.pubkey === feePayer) return -1;
    if (b.pubkey === feePayer) return 1;
    const rank = (meta: AccountMeta) => meta.isSigner ? (meta.isWritable ? 0 : 1) : (meta.isWritable ? 2 : 3);
    return rank(a) - rank(b) || a.order - b.order;
  });
  if (accounts.length > 256) throw new Error("Phoenix transaction exceeds the legacy account-key limit.");
  const signerAccounts = accounts.filter((account) => account.isSigner);
  if (signerAccounts.length !== 1 || signerAccounts[0].pubkey !== feePayer) {
    throw new Error("Phoenix transaction requires additional signers not available in the connected wallet.");
  }
  const accountIndex = new Map(accounts.map((account, index) => [account.pubkey, index]));
  const readonlySigned = signerAccounts.filter((account) => !account.isWritable).length;
  const readonlyUnsigned = accounts.filter((account) => !account.isSigner && !account.isWritable).length;

  const message: number[] = [
    signerAccounts.length,
    readonlySigned,
    readonlyUnsigned,
    ...encodeShortVector(accounts.length),
  ];
  for (const account of accounts) message.push(...decodeBase58(account.pubkey));
  message.push(...decodeBase58(blockhash));
  message.push(...encodeShortVector(instructions.length));

  for (const instruction of instructions) {
    const programIndex = accountIndex.get(instruction.programId);
    if (programIndex === undefined) throw new Error("Phoenix transaction program index is missing.");
    const keyIndexes = instruction.keys.map((key) => {
      const index = accountIndex.get(key.pubkey);
      if (index === undefined) throw new Error("Phoenix transaction account index is missing.");
      return index;
    });
    message.push(programIndex, ...encodeShortVector(keyIndexes.length), ...keyIndexes);
    message.push(...encodeShortVector(instruction.data.length), ...instruction.data);
  }

  const transaction = [
    ...encodeShortVector(signerAccounts.length),
    ...new Array(signerAccounts.length * 64).fill(0),
    ...message,
  ];
  if (transaction.length > 1_232) {
    throw new Error("Phoenix transaction exceeds Solana's packet size. Reduce order complexity and retry.");
  }
  return {
    serializedTxBase64: Buffer.from(transaction).toString("base64"),
    blockhash,
    lastValidBlockHeight,
    transactionSizeBytes: transaction.length,
    instructionCount: instructions.length,
    requiredSignerCount: signerAccounts.length,
    feePayer,
  };
}

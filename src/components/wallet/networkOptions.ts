import { chainReadHost, type PhoenixNetwork } from "@/lib/cardano";

/**
 * Whether a network picker lists Preview. A build with no chain source for it
 * cannot read a balance or send there, so picking it would only lead to an
 * error. `current` is the network already selected: it stays listed, or the
 * picker would show a different one from the one in use.
 *
 * Preprod and Mainnet are always listed. A build that lacks those is set up
 * wrong, and the screen says so instead of hiding them.
 */
export const offersPreview = (current: PhoenixNetwork): boolean => current === 2 || chainReadHost(2) !== null;

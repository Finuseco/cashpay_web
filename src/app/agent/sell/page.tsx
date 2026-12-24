import { PosClient } from "@/components/agent/pos-client";
import { jojoFlatCategories } from '@/lib/jojo-categories';
import { getAgentProducts } from '@/lib/actions/agent.actions';
import { getAuthenticatedUser } from "@/lib/actions/user.actions";
import type { Product, ProductCategory } from '@/lib/types';

export default async function AgentSellPage() {
    const user = await getAuthenticatedUser();
    if (!user) {
        return <div>Veuillez vous connecter pour accéder au POS.</div>;
    }

    const products: Product[] = await getAgentProducts(user.id);
    
    // Categories are not in DB, so we keep them static for now
    const categories: ProductCategory[] = jojoFlatCategories() as ProductCategory[];

    return (
        <PosClient initialProducts={products} categories={categories} agent={user} />
    );
}

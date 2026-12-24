import { ProductManagementClient } from '@/components/agent/product-management-client';
import { jojoFlatCategories } from '@/lib/jojo-categories';
import type { Product, ProductCategory, Boutique } from '@/lib/types';
import { getAgentProducts, getAgentBoutiques } from '@/lib/actions/agent.actions';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';

export default async function AgentProductsPage() {
    const user = await getAuthenticatedUser();
    if (!user) {
        return <div>Veuillez vous connecter pour voir vos produits.</div>;
    }
    
    const [products, boutiques] = await Promise.all([
        getAgentProducts(user.id),
        getAgentBoutiques(user.id),
    ]);
    
    // Categories are now expanded
    const categories: ProductCategory[] = jojoFlatCategories() as ProductCategory[];

    return (
        <ProductManagementClient initialProducts={products} categories={categories} boutiques={boutiques} />
    );
}

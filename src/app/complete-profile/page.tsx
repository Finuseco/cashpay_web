import { redirect } from 'next/navigation';
import { verifiedRegistrationPhone } from '@/lib/registration-proof';
import CompleteProfilePageClient from './complete-profile-client';

export default async function CompleteProfilePage() {
    const phone = await verifiedRegistrationPhone();
    if (!phone) redirect('/register');
    return <CompleteProfilePageClient phone={phone} />;
}

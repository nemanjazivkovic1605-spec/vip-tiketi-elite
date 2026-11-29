import { resendEmailService } from './resendEmailService';

type WelcomeEmailPayload = {
  email: string;
  name: string;
  planName?: string;
  authToken: string;
};

export const sendWelcomeEmail = async ({ email, name, planName, authToken }: WelcomeEmailPayload) => {
  await resendEmailService.sendWelcomeEmail({ email, name, planName }, authToken);
};

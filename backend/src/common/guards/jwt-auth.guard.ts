import {
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import {
  InjectThrottlerStorage,
  ThrottlerException,
  ThrottlerStorage,
} from '@nestjs/throttler';
import { GLOBAL_THROTTLE } from '../constants/throttle-limits.constants';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private readonly reflector: Reflector,
    @InjectThrottlerStorage() private readonly storage: ThrottlerStorage,
  ) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    try {
      return (await super.canActivate(context)) as boolean;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        await this.countAuthFailure(context);
      }
      throw error;
    }
  }

  /**
   * O 401 encerra a requisição antes do UserAwareThrottlerGuard, então token
   * ausente, forjado, expirado ou revogado é contado aqui, por IP.
   */
  private async countAuthFailure(context: ExecutionContext): Promise<void> {
    const { ip } = context.switchToHttp().getRequest();
    const { ttl, limit } = GLOBAL_THROTTLE;
    const { isBlocked } = await this.storage.increment(
      `auth-failure:${ip}`,
      ttl,
      limit,
      ttl,
      'default',
    );

    if (isBlocked) {
      throw new ThrottlerException();
    }
  }
}

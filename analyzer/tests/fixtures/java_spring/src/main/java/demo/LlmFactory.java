package demo;

import demo.util.Texts;

import java.util.Map;
import java.util.function.Supplier;

/** 工厂模式样例:类被当值交出(X.class / X::new),测 via=factory 类引用逃逸。 */
public class LlmFactory {

    public String describe(String raw) {
        return Texts.clean(raw);
    }

    public Class<?> resolveServiceClass() {
        return MailService.class;
    }

    public Map<String, Class<?>> registry() {
        return Map.of("mail", MailService.class);
    }

    public Supplier<MailService> supplier() {
        return MailService::new;
    }
}

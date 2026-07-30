package demo;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class UserController {

    @Autowired
    private MailService mailService;

    private final ApplicationEventPublisher publisher;
    private final Object kafkaTemplate = null;

    public UserController(ApplicationEventPublisher publisher, AuditService auditService) {
        this.publisher = publisher;
    }

    @GetMapping("/users")
    public String createUser(String name) {
        publisher.publishEvent(new UserCreated(name));
        return name;
    }
}
